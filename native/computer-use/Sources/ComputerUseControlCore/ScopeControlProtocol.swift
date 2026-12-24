import Foundation
import CoreFoundation
#if !CORE_CHECKS
import ComputerUseApproval
#endif

/// Version 2 is a separate capability: accepting this envelope never grants authority or starts an operation.
/// Callers must still perform authenticated approval, binding, fencing and all native action checks.
public struct ScopeControlRequest {
    public let channel: ControlChannel
    public let operation: String
    public let body: [String: Any]

    static let shapes: [String: Set<String>] = [
        "scope-status": [], "scope-catalog": [], "scope-disconnect-owner": [],
        "scope-request-approval": ["approvalId", "scope", "caller", "label", "expiresAt"],
        "scope-approval-status": ["approvalId", "caller"],
        "scope-open-grant": ["approvalId", "scope", "caller"],
        "scope-observe": ["grant", "caller"],
        "scope-capture": ["grant", "caller", "snapshotId", "displayId"],
        "scope-click": ["grant", "caller", "requestId", "snapshotId", "displayId", "x", "y", "button", "clickCount"],
        "scope-type-text": ["grant", "caller", "requestId", "snapshotId", "text"],
        "scope-key": ["grant", "caller", "requestId", "snapshotId", "key", "modifiers"],
        "scope-scroll": ["grant", "caller", "requestId", "snapshotId", "displayId", "x", "y", "deltaX", "deltaY"],
        "scope-drag": ["grant", "caller", "requestId", "snapshotId", "displayId", "x", "y", "endX", "endY"],
        "scope-focus-app": ["grant", "caller", "requestId", "snapshotId", "applicationId"],
        // One Accessibility element of the observation's elements reading, by ref (ScopedElements). `text` for the text actions,
        // x/y (move) or width/height (resize) for a window's geometry.
        "scope-act": ["grant", "caller", "requestId", "snapshotId", "ref", "action"],
        "scope-receipt": ["grant", "caller", "requestId"],
        // The person's secret entry window (SecretEntry.swift): `purpose` is shown to them and is never a value;
        // `targetPid`/`targetProcessStart` are the front app of the AI's observation (Control refuses any other). The status
        // read answers that entry's receipt only and never shows a window.
        "scope-request-secret": ["grant", "caller", "requestId", "purpose", "targetPid", "targetProcessStart"],
        "scope-secret-status": ["grant", "caller", "requestId"],
        // A macOS consent alert in front (ProtectedApproval.swift, 2026-12-13): inspect reads it and presses nothing;
        // press shows Control's window with the one `button` (a title the inspect read) and presses it only after the
        // person's own click there; status reads that request's receipt. `hostBundles` are the AI's own host apps, read by
        // the main app from its process ancestry, so Control refuses an alert that would widen them.
        "scope-protected-inspect": ["grant", "caller", "hostBundles"],
        "scope-protected-press": ["grant", "caller", "requestId", "dialogId", "button", "hostBundles"],
        "scope-protected-status": ["grant", "caller", "requestId"],
        "scope-revoke": ["grant", "caller"], "scope-revoke-session": ["sessionId"], "scope-standing-off": [],
        "scope-release-application": ["occupancyId", "takeBack"]]
    public static let agentOperations: Set<String> = ["scope-status", "scope-request-approval", "scope-approval-status",
        "scope-open-grant", "scope-observe", "scope-capture", "scope-click", "scope-type-text", "scope-key", "scope-scroll",
        "scope-drag", "scope-focus-app", "scope-act", "scope-receipt", "scope-revoke", "scope-revoke-session", "scope-disconnect-owner",
        // 2026-11-22: announced in status/open-grant, so the host sends them only to a Control that has them.
        "scope-request-secret", "scope-secret-status",
        // 2026-12-13: announced the same way; an older Control answers nothing the host would send.
        "scope-protected-inspect", "scope-protected-press", "scope-protected-status",
        // The main app's 「끄기」 (sent over the sidecar's link): ends the standing allowance. Nothing turns it on but
        // Control's own window.
        "scope-standing-off", "scope-release-application"]
    public static let managementOperations: Set<String> = ["scope-status", "scope-catalog", "scope-request-approval",
        "scope-approval-status", "scope-revoke", "scope-revoke-session", "scope-disconnect-owner"]

    /// These accessors are used only after strict decode; callers still bind every value to the authenticated owner.
    public var caller: ControlCaller? { ControlRequest.caller(body["caller"]) }
    public var parsedScope: ScopeApprovalScope? { Self.scope(body["scope"]) }

    public static func scope(_ value: Any?) -> ScopeApprovalScope? {
        guard let object = value as? [String: Any], let kind = object["kind"] as? String else { return nil }
        if kind == "desktop", Set(object.keys) == ["kind"] { return .desktop }
        guard kind == "application", Set(object.keys) == ["kind", "application"],
              let a = object["application"] as? [String: Any],
              Set(a.keys) == ["bundleId", "teamId", "codeHash", "pid", "processStart"],
              let bundle = a["bundleId"] as? String, let team = a["teamId"] as? String,
              let hash = a["codeHash"] as? String, let start = a["processStart"] as? String,
              let pid = ControlRequest.integer(a["pid"]), pid > 0, pid <= Int64(Int32.max) else { return nil }
        let application = ScopeApplicationIdentity(bundleId: bundle, teamId: team, codeHash: hash, pid: Int32(pid), processStart: start)
        return ComputerUseScopeApproval.validApplication(application) ? .application(application) : nil
    }

    public static func decode(_ data: Data) throws -> ScopeControlRequest {
        guard data.count <= ControlLimits.requestBytes, let object = try? JSONSerialization.jsonObject(with: data),
              let body = object as? [String: Any], ControlRequest.integer(body["v"]) == 2,
              let channelName = body["channel"] as? String, let channel = ControlChannel(rawValue: channelName),
              let op = body["op"] as? String, let shape = shapes[op],
              (channel == .agent ? agentOperations : managementOperations).contains(op),
              Set(body.keys).isSuperset(of: shape.union(["v", "channel", "op"])) else { throw ControlError.invalid }
        // applicationId on click/key/text aims the input at that observed app in the background (it need not be in front).
        // pointer on a click takes the real pointer even on an accessible control (Grok Bot ignored an Accessibility press).
        // elements (and bundleId, the app to read) on observe also reads one app's Accessibility elements for scope-act.
        let optional: Set<String> = op == "scope-click" ? ["axOnly", "applicationId", "pointer"] : op == "scope-capture" ? ["maxBytes"]
            : op == "scope-type-text" || op == "scope-key" ? ["applicationId"] : op == "scope-observe" ? ["elements", "bundleId", "find", "waitMs", "gone", "windows", "claudeCode", "windowOnly", "pageContext", "mark"]
            : op == "scope-act" ? ["text", "x", "y", "width", "height"]
            : op == "scope-open-grant" || op == "scope-revoke" && channel == .agent ? ["occupancyId"] : []
        guard Set(body.keys).isSubset(of: shape.union(["v", "channel", "op"]).union(optional)) else { throw ControlError.invalid }
        if let value = body["occupancyId"] {
            guard let id = value as? String, UUID(uuidString: id)?.uuidString.lowercased() == id else { throw ControlError.invalid }
        }
        if let value = body["takeBack"] {
            guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { throw ControlError.invalid }
        }
        if let value = body["maxBytes"] {
            guard let n = ControlRequest.integer(value), (1024...240000).contains(n) else { throw ControlError.invalid }
        }
        if shape.contains("approvalId"), ControlRequest.approvalId(body["approvalId"]) == nil { throw ControlError.invalid }
        if shape.contains("scope"), scope(body["scope"]) == nil { throw ControlError.invalid }
        if shape.contains("caller"), ControlRequest.caller(body["caller"]) == nil { throw ControlError.invalid }
        if shape.contains("label"), ControlRequest.label(body["label"]) == nil { throw ControlError.invalid }
        if shape.contains("expiresAt"), !(ControlRequest.integer(body["expiresAt"]).map { $0 > 0 } ?? false) { throw ControlError.invalid }
        if shape.contains("grant"), ControlRequest.grantId(body["grant"]) == nil { throw ControlError.invalid }
        if shape.contains("requestId"), ControlRequest.requestId(body["requestId"]) == nil { throw ControlError.invalid }
        if shape.contains("purpose") {
            guard let purpose = body["purpose"] as? String, SecretEntryPurpose.valid(purpose) else { throw ControlError.invalid }
        }
        if shape.contains("targetPid") {
            guard let pid = ControlRequest.integer(body["targetPid"]), pid > 0, pid <= Int64(Int32.max),
                  let start = body["targetProcessStart"] as? String, (1...20).contains(start.utf8.count), start.first != "0",
                  start.utf8.allSatisfy({ (0x30...0x39).contains($0) }) else { throw ControlError.invalid }
        }
        if shape.contains("dialogId") {
            guard let id = body["dialogId"] as? String, ProtectedApprovalDigest.valid(id) else { throw ControlError.invalid }
        }
        if op == "scope-protected-press" {
            guard let title = body["button"] as? String, ProtectedDialogClassifier.validButton(title) else { throw ControlError.invalid }
        }
        if shape.contains("hostBundles") {
            guard let bundles = body["hostBundles"] as? [String], bundles.count <= ProtectedApprovalLimits.hostBundles,
                  bundles.allSatisfy(validBundle) else { throw ControlError.invalid }
        }
        for key in ["snapshotId", "displayId", "applicationId"] where shape.contains(key) || optional.contains(key) && body[key] != nil {
            guard ControlRequest.token(body[key], ControlLimits.snapshotBytes) != nil else { throw ControlError.invalid }
        }
        if shape.contains("sessionId") {
            guard let session = body["sessionId"] as? String,
                  ComputerUseApproval.validCaller(ApprovalCaller(sessionId: session, lane: "x")) else { throw ControlError.invalid }
        }
        for key in ["x", "y", "endX", "endY"] where shape.contains(key) {
            guard ControlRequest.coordinate(body[key]) != nil else { throw ControlError.invalid }
        }
        for key in ["deltaX", "deltaY"] where shape.contains(key) {
            guard let value = ControlRequest.integer(body[key]), (-1200...1200).contains(value) else { throw ControlError.invalid }
        }
        if shape.contains("text") || optional.contains("text") && body["text"] != nil {
            guard let value = body["text"] as? String, !value.isEmpty, !value.utf8.contains(0),
                  value.utf8.count <= ControlLimits.valueBytes else { throw ControlError.invalid }
        }
        if op == "scope-observe" {
            if let value = body["elements"] {
                guard CFGetTypeID(value as CFTypeRef) == CFBooleanGetTypeID(), value as? Bool == true else { throw ControlError.invalid }
            }
            if let value = body["bundleId"] {
                guard body["elements"] != nil, let bundle = value as? String, validBundle(bundle) else { throw ControlError.invalid }
            }
            // find keeps the lines holding that text; waitMs waits for one to appear (or with gone, for none to be left).
            if let value = body["find"] {
                guard body["elements"] != nil, let text = value as? String, validFind(text) else { throw ControlError.invalid }
            }
            if let value = body["waitMs"] {
                guard body["find"] != nil, let ms = ControlRequest.integer(value), (100...5000).contains(ms) else { throw ControlError.invalid }
            }
            if let value = body["gone"] {
                guard body["waitMs"] != nil, CFGetTypeID(value as CFTypeRef) == CFBooleanGetTypeID(), value as? Bool == true else { throw ControlError.invalid }
            }
            // windows (the host saw `elementFeatures`): window lines carry their frame, and minimized windows are listed.
            // pageContext: which site each page is, page fields and dialogs, the default button, a digest of cut text.
            for key in ["windows", "claudeCode", "windowOnly", "pageContext"] {
                if let value = body[key] {
                    guard body["elements"] != nil, CFGetTypeID(value as CFTypeRef) == CFBooleanGetTypeID(), value as? Bool == true else { throw ControlError.invalid }
                }
            }
            if body["windowOnly"] != nil {
                guard body["windows"] != nil, body["claudeCode"] == nil, body["find"] == nil else { throw ControlError.invalid }
            }
            // mark (the host saw `elementFeatures`): the host's own Hands reading of the app named by bundleId. Control outlines
            // that app's window as the one the AI works in, as it does for the app of an action.
            if let value = body["mark"] {
                guard body["elements"] != nil, body["bundleId"] != nil, CFGetTypeID(value as CFTypeRef) == CFBooleanGetTypeID(),
                      value as? Bool == true else { throw ControlError.invalid }
            }
        }
        if op == "scope-act" {
            guard let ref = body["ref"] as? String, validRef(ref), let action = body["action"] as? String,
                  actOperations.contains(action), (body["text"] != nil) == actTextOperations.contains(action),
                  Set(["x", "y", "width", "height"].filter { body[$0] != nil }) == actGeometry[action, default: []] else { throw ControlError.invalid }
            for key in ["x", "y"] where body[key] != nil {
                guard let value = ControlRequest.integer(body[key]), (-100_000...100_000).contains(value) else { throw ControlError.invalid }
            }
            for key in ["width", "height"] where body[key] != nil {
                guard let value = ControlRequest.integer(body[key]), (1...100_000).contains(value) else { throw ControlError.invalid }
            }
        }
        if op == "scope-click" {
            guard let button = body["button"] as? String, ["left", "right"].contains(button),
                  let count = ControlRequest.integer(body["clickCount"]), [1, 2].contains(count) else { throw ControlError.invalid }
            if let value = body["axOnly"] {
                guard CFGetTypeID(value as CFTypeRef) == CFBooleanGetTypeID(), let flag = value as? Bool,
                      !flag || button == "left" && count == 1 else { throw ControlError.invalid }
            }
            if let value = body["pointer"] {
                guard CFGetTypeID(value as CFTypeRef) == CFBooleanGetTypeID(), let flag = value as? Bool,
                      !flag || body["axOnly"] as? Bool != true else { throw ControlError.invalid }
            }
        }
        if op == "scope-key" {
            guard let key = body["key"] as? String, validKey(key), let modifiers = body["modifiers"] as? [String],
                  modifiers.count <= 4, Set(modifiers).count == modifiers.count,
                  modifiers.allSatisfy({ ["cmd", "ctrl", "alt", "shift"].contains($0) }) else { throw ControlError.invalid }
        }
        return ScopeControlRequest(channel: channel, operation: op, body: body)
    }

    /// What scope-act does to an element (ScopedElements.actions mirrors this list).
    public static let actOperations: Set<String> = ["press", "focus", "type", "set-value", "clear", "show-menu", "increment", "decrement",
                                                    "scroll-to", "select", "expand", "collapse", "check", "uncheck",
                                                    "choose", "raise", "minimize", "menu", "move", "resize", "maximize", "restore", "close"]
    /// The actions that carry `text` (and must): typed text, a value, an option's title, a menu path `File>Save`.
    public static let actTextOperations: Set<String> = ["type", "set-value", "choose", "menu"]
    /// The window actions that carry geometry (and must): a new top-left (global points, as the observation's displays) or size.
    public static let actGeometry: [String: Set<String>] = ["move": ["x", "y"], "resize": ["width", "height"]]
    /// What this Control's elements path does beyond `scope-act`, announced when a grant opens: the host asks for it
    /// (observe `windows`) and sends window geometry only when it is listed, so an older Control is never sent either.
    public static let elementFeatures = ["windows", "claude-code-draft", "window-close", "page-context", "mark"]
    /// What `find` may hold: 1…100 UTF-16 units (as the host counts), no control characters, not only spaces.
    public static func validFind(_ text: String) -> Bool {
        (1...100).contains(text.utf16.count) && !text.unicodeScalars.contains { $0.properties.generalCategory == .control }
            && !text.trimmingCharacters(in: .whitespaces).isEmpty
    }
    /// e1…e9999, the ref an elements reading gave; only meaningful with that reading's observation.
    public static func validRef(_ ref: String) -> Bool {
        let bytes = Array(ref.utf8)
        guard (2...5).contains(bytes.count), bytes[0] == 101, (49...57).contains(bytes[1]) else { return false }
        return bytes.dropFirst(2).allSatisfy { (48...57).contains($0) }
    }
    public static func validBundle(_ bundle: String) -> Bool {
        (1...200).contains(bundle.utf8.count) && bundle.utf8.allSatisfy { (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 46 || $0 == 45 }
    }
    private static func validKey(_ key: String) -> Bool {
        if key.utf8.count == 1, let b = key.utf8.first, (48...57).contains(b) || (65...90).contains(b) || (97...122).contains(b) { return true }
        return ["Enter", "Escape", "Tab", "Space", "Backspace", "Delete", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
                "Home", "End", "PageUp", "PageDown"].contains(key)
    }
}
