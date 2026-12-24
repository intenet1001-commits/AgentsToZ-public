import XCTest
@testable import ComputerUseEngine

/// The bounded focus search the guard uses below an app (old path) and, when an Electron/Chromium app's own focus is
/// empty, below its focused window. Plain trees stand in for Accessibility.
final class FocusSearchTests: XCTestCase {
    private struct Refused: Error {}
    private final class Node {
        let id: Int, role: String, subrole: String?, focused: Bool?, children: [Node]?
        init(_ id: Int, _ role: String, subrole: String? = nil, focused: Bool? = false, children: [Node]? = []) {
            self.id = id; self.role = role; self.subrole = subrole; self.focused = focused; self.children = children
        }
    }
    private func probe(expired: @escaping () -> Bool = { false }, failRoleOf: Int? = nil) -> FocusSearchProbe<Node> {
        FocusSearchProbe(prepare: { _ in }, focused: { $0.focused },
            roles: { node in if node.id == failRoleOf { throw Refused() }; return (node.role, node.subrole) },
            children: { $0.children }, identity: { AnyHashable($0.id) }, expired: expired, refuse: { Refused() })
    }
    private func window(_ children: [Node]) -> Node { Node(0, "AXWindow", focused: nil, children: children) }

    func testOneFocusedTextFieldDeepInWebContentIsFound() throws {
        let field = Node(4, "AXTextArea", focused: true, children: nil)
        let root = window([Node(1, "AXGroup", children: [Node(2, "AXWebArea", children: [Node(3, "AXGroup", children: [field])])]),
                           Node(5, "AXButton", children: nil)])
        let found = try XCTUnwrap(FocusSearch.single(below: root, probe: probe(), acceptNonText: false, limit: 64))
        XCTAssertTrue(found.node === field)
        XCTAssertEqual(found.role, "AXTextArea")
    }
    func testNoneOrTwoFocusedTargetsIsNoAnswer() throws {
        XCTAssertNil(try FocusSearch.single(below: window([Node(1, "AXTextField")]), probe: probe(), acceptNonText: false, limit: 64))
        let two = window([Node(1, "AXTextField", focused: true, children: nil), Node(2, "AXTextArea", focused: true, children: nil)])
        XCTAssertNil(try FocusSearch.single(below: two, probe: probe(), acceptNonText: false, limit: 64))
    }
    func testFocusedContainersArePassedThroughAndTheRootsOwnFocusIsNotRead() throws {
        let field = Node(3, "AXTextField", focused: true, children: nil)
        let root = Node(0, "AXTextField", focused: true, children: [Node(1, "AXWebArea", focused: true, children: [Node(2, "AXGroup", focused: true, children: [field])])])
        XCTAssertTrue(try FocusSearch.single(below: root, probe: probe(), acceptNonText: false, limit: 64)?.node === field)
    }
    func testASecureOrUnknownOrNonTextFocusRefuses() {
        for focused in [Node(1, "AXSecureTextField", focused: true, children: nil), Node(1, "AXTextField", subrole: "AXSecureTextField", focused: true, children: nil),
                        Node(1, "AXTextArea", subrole: "AXUnknown", focused: true, children: nil), Node(1, "AXButton", focused: true, children: nil),
                        Node(1, "AXGroup", subrole: "AXSecureTextField", focused: true, children: nil)] {
            XCTAssertThrowsError(try FocusSearch.single(below: window([focused]), probe: probe(), acceptNonText: false, limit: 64))
        }
        // A pointer target may be a button; a secure field still refuses.
        XCTAssertNotNil(try FocusSearch.single(below: window([Node(1, "AXButton", focused: true, children: nil)]), probe: probe(), acceptNonText: true, limit: 64))
        XCTAssertThrowsError(try FocusSearch.single(below: window([Node(1, "AXSecureTextField", focused: true, children: nil)]), probe: probe(), acceptNonText: true, limit: 64))
    }
    func testUnreadableOrRepeatedOrOversizedOrSlowTreesRefuse() {
        let field = Node(2, "AXTextField", focused: true, children: nil)
        XCTAssertThrowsError(try FocusSearch.single(below: window([field]), probe: probe(failRoleOf: 2), acceptNonText: false, limit: 64))
        let shared = Node(1, "AXGroup", children: [])
        XCTAssertThrowsError(try FocusSearch.single(below: window([shared, shared]), probe: probe(), acceptNonText: false, limit: 64))
        let wide = window((1...10).map { Node($0, "AXGroup") })
        XCTAssertThrowsError(try FocusSearch.single(below: wide, probe: probe(), acceptNonText: false, limit: 8))
        XCTAssertNil(try FocusSearch.single(below: wide, probe: probe(), acceptNonText: false, limit: 11))
        var reads = 0
        XCTAssertThrowsError(try FocusSearch.single(below: wide, probe: probe(expired: { reads += 1; return reads > 3 }), acceptNonText: false, limit: 64))
        // A root without a child list proves nothing.
        XCTAssertThrowsError(try FocusSearch.single(below: Node(0, "AXWindow", children: nil), probe: probe(), acceptNonText: false, limit: 64))
    }
    func testGuardRolesStayTheSharedOnes() {
        XCTAssertEqual(ScopedOSGuard.containerRoles, FocusSearch.containerRoles)
        XCTAssertEqual(ScopedOSGuard.windowSearchLimit, 1024)
    }
}
