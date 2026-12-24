import ApplicationServices
import XCTest
@testable import ComputerUseEngine

final class ScopedInputIdentityTests: XCTestCase {
    func testBindBackgroundActionsOnly() {
        typealias Identity = ScopedElements.InputIdentity
        for role in ["AXButton", "AXRow"] {
            XCTAssertTrue(Identity.required(action: "press", role: role))
        }
        for role in ["AXTextField", "AXTextArea"] {
            XCTAssertTrue(Identity.required(action: "set-value", role: role))
            XCTAssertFalse(Identity.required(action: "type", role: role))
            XCTAssertFalse(Identity.required(action: "focus", role: role))
        }
        XCTAssertFalse(Identity.required(action: "press", role: "AXMenuItem"))
        XCTAssertFalse(Identity.required(action: "set-value", role: "AXSlider"))
    }

    func testWindowTitleSubroleAndUnclippedNamesMustAllRemainBound() {
        // Opaque AX stand-ins only. No queries against any running app or its UI.
        let first = AXUIElementCreateApplication(999_980)
        let second = AXUIElementCreateApplication(999_981)
        let prefix = String(repeating: "a", count: 175)
        func identity(_ window: AXUIElement? = nil, windowTitle: String? = "Original", subrole: String? = "AXSearchField",
                      title: String? = "Search", description: String? = "Find", placeholder: String? = nil) -> ScopedElements.InputIdentity {
            .init(window: window ?? first, windowTitle: windowTitle, subrole: subrole, title: title,
                  description: description, placeholder: placeholder)
        }
        let seen = identity()
        XCTAssertTrue(seen.matches(identity()))
        XCTAssertFalse(seen.matches(identity(second)))
        XCTAssertFalse(seen.matches(identity(windowTitle: "Different tab")))
        XCTAssertFalse(seen.matches(identity(windowTitle: nil)))
        XCTAssertFalse(seen.matches(identity(subrole: "AXSecureTextField")))
        XCTAssertFalse(seen.matches(identity(title: "Send")))
        XCTAssertFalse(seen.matches(identity(description: "Delete")))
        XCTAssertFalse(seen.matches(identity(placeholder: "Destination")))
        XCTAssertFalse(identity(title: prefix + "1").matches(identity(title: prefix + "2")))
        let anonymous = identity(windowTitle: nil, subrole: nil, title: nil, description: nil)
        XCTAssertTrue(anonymous.matches(identity(windowTitle: nil, subrole: nil, title: nil, description: nil)))
        XCTAssertFalse(anonymous.matches(identity(windowTitle: nil, subrole: nil, title: "Name", description: nil)))
    }
}
