import Foundation

/// How a bounded focus search reads one element. Every read may fail; a result the guard cannot interpret throws.
/// The Accessibility adapter lives in ScopedOSGuard; tests use plain trees. Only focus, role and subrole metadata and
/// the child list are read — never a value, title or label.
struct FocusSearchProbe<Node> {
    /// Called once per element before any read (the AX adapter sets its messaging timeout here).
    var prepare: (Node) throws -> Void
    /// nil when the element has no focus attribute; throws on any other failure or a malformed value.
    var focused: (Node) throws -> Bool?
    /// The role and the subrole when it has one; throws when unreadable or malformed.
    var roles: (Node) throws -> (role: String, subrole: String?)
    /// nil when the element has no children attribute; throws on any other failure.
    var children: (Node) throws -> [Node]?
    var identity: (Node) -> AnyHashable
    /// True once the time budget is spent.
    var expired: () -> Bool
    var refuse: () -> any Error
}

enum FocusSearch {
    /// Roles whose focus does not name the element that receives input; the search continues below them.
    static let containerRoles: Set<String> = ["AXWebArea", "AXGroup", "AXScrollArea", "AXWindow"]
    static let textRoles: Set<String> = ["AXTextField", "AXTextArea"]

    static func safeFocus(role: String, subrole: String?, forText: Bool = true) -> Bool {
        guard role != "AXSecureTextField", subrole != "AXSecureTextField" else { return false }
        if let subrole, subrole == "AXUnknown" || subrole.hasPrefix("AXSecure") { return false }
        // A generic web/terminal focus is not by itself a secure input. Global secure-input, identity and protected
        // surfaces are checked separately; malformed focus metadata and explicit secure roles remain refused.
        if textRoles.contains(role) { return true }
        if forText { return false }
        // AXComboBox takes keys, never text: a web popover's search box holds focus while the popover is open (Orca's model
        // and effort picker, 2026-12-14), and without it Escape could not close the popover. Typing into it stays refused.
        return ["AXComboBox", "AXWebArea", "AXGroup", "AXScrollArea", "AXWindow", "AXButton", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXLink", "AXMenuItem",
                "AXMenuBarItem", "AXMenu", "AXSlider", "AXIncrementor"].contains(role)
    }

    /// Breadth-first below `root` (whose own focus is not read): exactly one explicitly focused, known nonsecure target,
    /// or nil when there is none or more than one. A focused container is passed through; any other focused element that
    /// is not a safe target refuses, as do a repeated element, an unreadable read, more than `limit` elements or the time.
    static func single<Node>(below root: Node, probe: FocusSearchProbe<Node>, acceptNonText: Bool, limit: Int) throws
        -> (node: Node, role: String, subrole: String?)? {
        var queue: [Node] = [root], visited = Set<AnyHashable>(), count = 0
        var matches: [(node: Node, role: String, subrole: String?)] = []
        while !queue.isEmpty {
            guard count < limit, !probe.expired() else { throw probe.refuse() }
            let element = queue.removeFirst()
            guard visited.insert(probe.identity(element)).inserted else { throw probe.refuse() }
            count += 1
            try probe.prepare(element)
            if count > 1, try probe.focused(element) == true {
                let (role, subrole) = try probe.roles(element)
                if containerRoles.contains(role), subrole != "AXSecureTextField" {
                    // Its children are inspected below.
                } else if safeFocus(role: role, subrole: subrole, forText: !acceptNonText) {
                    matches.append((element, role, subrole))
                } else {
                    throw probe.refuse()
                }
            }
            guard let children = try probe.children(element) else {
                if count == 1 { throw probe.refuse() }
                continue
            }
            guard queue.count + children.count <= limit else { throw probe.refuse() }
            queue.append(contentsOf: children)
        }
        return matches.count == 1 ? matches[0] : nil
    }
}
