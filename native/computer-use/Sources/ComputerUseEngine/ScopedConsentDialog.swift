import AppKit
import ApplicationServices
import ComputerUseControlCore
import CryptoKit
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

/// The native parts of a protected approval (ComputerUseControlCore/ProtectedApproval.swift): read the one macOS consent
/// alert on screen, picture it, and press one of its buttons by Accessibility. Every judgement is the pure classifier's.
///
/// The alert is found by its owner (the window list's process, its bundle ID and its Apple code signature as
/// `com.apple.UserNotificationCenter`) and its structure (one Accessibility walk of that window), never by trusting its
/// words; words only ever add a refusal (a credential, Gatekeeper or self-escalating prompt). The press is
/// `kAXPressAction` on the exact button element, once. When macOS ignores it the alert stays as it was, and the outcome
/// says so (`refused:os-ignores-synthetic-input`): nothing else is tried (no posted click, no script, no keyboard).
@MainActor public enum ScopedConsentDialog {
    public static let ownerIdentifier = "com.apple.UserNotificationCenter"
    /// Container roles walked through without describing them; the alert's icon is an image.
    static let containers: Set<String> = ["AXGroup", "AXScrollArea", "AXSplitGroup", "AXLayoutArea", "AXImage", "AXGrowArea", "AXUnknown"]
    static let fields: Set<String> = ["AXTextField", "AXSecureTextField", "AXTextArea", "AXComboBox", "AXSearchField"]
    /// The title bar's own buttons are not the alert's buttons.
    static let windowButtons: Set<String> = ["AXCloseButton", "AXMinimizeButton", "AXZoomButton", "AXFullScreenButton"]
    /// A protected app in front that is not a security surface but is never pressed by this path.
    static let excludedFrontBundles: Set<String> = ["com.apple.systempreferences", "com.apple.keychainaccess", "com.apple.settings"]

    public struct Found {
        public let dialog: ProtectedDialog
        public let dialogId: String
        let windowId: UInt32
        let pid: Int32
        let frame: CGRect
        let buttons: [String: AXUIElement]
    }

    /// Display names of the AI's own host apps, from their bundle IDs (the installed app's names and the running one's).
    public static func hostNames(_ bundles: [String]) -> [String] {
        var names: [String] = []
        for bundle in bundles.prefix(ProtectedApprovalLimits.hostBundles) {
            if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle) {
                names.append(FileManager.default.displayName(atPath: url.path))
                names.append(url.deletingPathExtension().lastPathComponent)
                if let info = Bundle(url: url) {
                    for key in ["CFBundleDisplayName", "CFBundleName"] { if let name = info.object(forInfoDictionaryKey: key) as? String { names.append(name) } }
                }
            }
            for app in NSRunningApplication.runningApplications(withBundleIdentifier: bundle) {
                if let name = app.localizedName { names.append(name) }
            }
        }
        return names.filter { !$0.isEmpty }
    }

    /// The one consent alert on screen, or the refusal the classifier names (thrown as its raw value).
    public static func read(hostBundles: [String]) throws -> Found {
        let windows = try ScopedOSGuard.visibleWindows()
        let own = getpid()
        var surfaces: [String] = [], alerts: [ScopedOSWindow] = []
        for window in windows where window.pid != own {
            guard let bundle = NSRunningApplication(processIdentifier: window.pid)?.bundleIdentifier?.lowercased(), !bundle.isEmpty,
                  ScopedProtectedTargets.blocksWhileVisible(bundleId: bundle) else { continue }
            surfaces.append(bundle)
            if bundle == ProtectedDialog.owner { alerts.append(window) }
        }
        let front = NSWorkspace.shared.frontmostApplication
        let frontBundle = front?.processIdentifier == own ? nil : front?.bundleIdentifier?.lowercased()
        let excludedFront = frontBundle.map { excludedFrontBundles.contains($0) || $0.hasPrefix("com.intenet.agentstozbycs.") } ?? false
        var appleSigned = false, elements: [ProtectedDialogReading.Element] = [], complete = false
        var buttons: [String: AXUIElement] = [:], start: UInt64?
        if alerts.count == 1, let alert = alerts.first {
            start = ScopedOSGuard.verifiedApple(alert.pid, identifier: ownerIdentifier)
            appleSigned = start != nil
            if appleSigned, let walked = walk(pid: alert.pid, frame: alert.frame) {
                elements = walked.elements; complete = walked.complete; buttons = walked.buttons
            }
        }
        let reading = ProtectedDialogReading(surfaceWindows: surfaces, excludedFront: excludedFront, appleSigned: appleSigned,
                                             elements: elements, complete: complete)
        switch ProtectedDialogClassifier.classify(reading, hostNames: hostNames(hostBundles)) {
        case .failure(let reason): throw ControlError.refuse(reason.rawValue)
        case .success(let dialog):
            guard let alert = alerts.first, let start, ProcessGeneration.start(alert.pid) == start,
                  dialog.buttons.allSatisfy({ buttons[$0] != nil }) else { throw ControlError.refuse(ProtectedApprovalRefusal.dialogChanged.rawValue) }
            let bytes = ProtectedApprovalDigest.bytes(windowId: alert.id, pid: alert.pid, processStart: String(start),
                                                      text: dialog.text, buttons: dialog.buttons)
            let id = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined().prefix(32)
            return Found(dialog: dialog, dialogId: String(id), windowId: alert.id, pid: alert.pid, frame: alert.frame, buttons: buttons)
        }
    }

    /// One bounded walk of the alert's Accessibility window whose frame is the window list's: its text, buttons and any
    /// other control, in order. nil: no such window could be read.
    static func walk(pid: Int32, frame: CGRect) -> (elements: [ProtectedDialogReading.Element], complete: Bool, buttons: [String: AXUIElement])? {
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 1.0)
        guard let windows = attribute(app, kAXWindowsAttribute) as? [AXUIElement] else { return nil }
        let matching = windows.filter { self.frame(of: $0) == frame }
        guard matching.count == 1, let window = matching.first else { return nil }
        var elements: [ProtectedDialogReading.Element] = [], buttons: [String: AXUIElement] = [:]
        var queue: [(AXUIElement, Int)] = [(window, 0)], seen = 0, complete = true
        while !queue.isEmpty {
            let (element, depth) = queue.removeFirst()
            seen += 1
            guard seen <= ProtectedApprovalLimits.elements, depth <= 12 else { complete = false; break }
            let role = attribute(element, kAXRoleAttribute) as? String ?? "AXUnknown"
            let subrole = attribute(element, kAXSubroleAttribute) as? String
            if depth > 0 {
                switch role {
                case "AXStaticText":
                    elements.append(.text((attribute(element, kAXValueAttribute) as? String) ?? ""))
                case "AXButton":
                    if let subrole, windowButtons.contains(subrole) { break }
                    let title = (attribute(element, kAXTitleAttribute) as? String).flatMap { $0.isEmpty ? nil : $0 }
                        ?? (attribute(element, kAXDescriptionAttribute) as? String).flatMap { $0.isEmpty ? nil : $0 }
                    elements.append(.button(title))
                    if let title { buttons[title] = element }
                case _ where fields.contains(role): elements.append(.field)
                case _ where containers.contains(role): break
                default: elements.append(.control(role))
                }
            }
            if role == "AXButton" || role == "AXStaticText" { continue }
            var children: CFTypeRef?
            let error = AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &children)
            if error == .noValue || error == .attributeUnsupported { continue }
            guard error == .success, let list = children as? [AXUIElement] else { complete = false; continue }
            queue.append(contentsOf: list.map { ($0, depth + 1) })
        }
        return (elements, complete, buttons)
    }
    static func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
        return value
    }
    static func frame(of element: AXUIElement) -> CGRect? {
        guard let position = attribute(element, kAXPositionAttribute), let size = attribute(element, kAXSizeAttribute),
              CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
        var point = CGPoint.zero, extent = CGSize.zero
        guard AXValueGetValue(position as! AXValue, .cgPoint, &point), AXValueGetValue(size as! AXValue, .cgSize, &extent) else { return nil }
        return CGRect(origin: point, size: extent)
    }

    /// The alert's own window alone, as the grant capture's JPEG (≤1280 px, ≤240 000 bytes), or why there is none.
    public static func image(of found: Found) async -> (payload: [String: Any]?, image: CGImage?, unavailable: String?) {
        guard CGPreflightScreenCaptureAccess() else { return (nil, nil, "screen-permission-required") }
        guard let windows = try? await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true).windows else {
            return (nil, nil, "window-list-unavailable")
        }
        let matches = windows.filter { $0.windowID == found.windowId && $0.owningApplication?.processID == found.pid }
        guard matches.count == 1, let window = matches.first else { return (nil, nil, "window-not-shared") }
        let size = window.frame.size
        guard size.width.isFinite, size.height.isFinite, size.width > 0, size.height > 0 else { return (nil, nil, "window-not-shared") }
        // Twice its size in points (Retina-sharp text for the person), at most 1280 px on its longest side.
        let scale = min(2.0, WindowCaptureLimits.longestSide / max(size.width, size.height))
        let width = max(1, Int((size.width * scale).rounded(.down)))
        let height = max(1, Int((size.height * scale).rounded(.down)))
        let configuration = SCStreamConfiguration()
        configuration.width = width
        configuration.height = height
        configuration.showsCursor = false
        guard let image = try? await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow: window),
                                                                      configuration: configuration) else { return (nil, nil, "capture-failed") }
        for quality in [0.8, 0.6, 0.4, 0.25] {
            let buffer = NSMutableData()
            guard let destination = CGImageDestinationCreateWithData(buffer, UTType.jpeg.identifier as CFString, 1, nil) else { break }
            CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
            guard CGImageDestinationFinalize(destination) else { break }
            if buffer.length <= WindowCaptureLimits.jpegBytes {
                return (["mediaType": "image/jpeg", "data": (buffer as Data).base64EncodedString(), "width": image.width, "height": image.height],
                        image, nil)
            }
        }
        return (nil, image, "screen-image-too-large")
    }

    /// After the person's click in Control's window: read the alert again (it must still be exactly the one shown),
    /// `kAXPressAction` the one button, then watch it for `settleMs`. `live` is read right before the press.
    public static func press(dialogId: String, button: String, hostBundles: [String], live: () -> Bool) async -> ProtectedApprovalOutcome {
        let found: Found
        do { found = try read(hostBundles: hostBundles) }
        catch { return .refused(ProtectedApprovalOutcome.refusal(code: (error as? ControlError)?.code ?? "unknown")) }
        guard found.dialogId == dialogId else { return .refused(.dialogChanged) }
        guard let element = found.buttons[button], found.dialog.buttons.contains(button) else { return .refused(.unknownButton) }
        guard live() else { return .refused(.humanTookOver) }
        let accepted = AXUIElementPerformAction(element, kAXPressAction as CFString) == .success
        var after = ProtectedPressAfter.same
        let steps = max(1, ProtectedApprovalLimits.settleMs / 100)
        for _ in 0..<steps {
            try? await Task.sleep(nanoseconds: 100_000_000)
            after = state(after: found, hostBundles: hostBundles)
            if after == .gone || after == .changed { break }
        }
        return ProtectedPressVerdict.outcome(pressAccepted: accepted, after: after)
    }
    static func state(after found: Found, hostBundles: [String]) -> ProtectedPressAfter {
        guard let windows = try? ScopedOSGuard.visibleWindows() else { return .unreadable }
        guard windows.contains(where: { $0.id == found.windowId && $0.pid == found.pid }) else { return .gone }
        // Changed only when it reads as another alert; a reading that fails while the window is still there proves nothing.
        do { return try read(hostBundles: hostBundles).dialogId == found.dialogId ? .same : .changed }
        catch { return .unreadable }
    }
}
