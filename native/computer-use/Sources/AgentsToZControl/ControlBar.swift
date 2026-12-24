import AppKit
import ComputerUseApproval
import ComputerUseControlCore
import ComputerUseEngine
import Security

/// A floating bar shown while a v2 grant is open: who holds the Mac (the AI or the person) and the person's one verb,
/// 「직접 하기」 or 「AI에게 넘기기」, plus 「중단」. After 「중단」 under the standing allowance it stays as the paused bar
/// (2026-11-14): 「다시 맡기기」 ends the pause, under the same hardware-click rule as 「AI에게 넘기기」. It is a borderless panel that never becomes key or main, so no key
/// reaches it and Control never becomes frontmost from it. While the agent owns a whole-Mac grant, a status badge is also
/// shown in a corner of each display, the upper left unless a window's title bar is there. All of these native status
/// windows are registered with the engine's overlay guard.
/// The window the AI is working in carries a green outline just outside it and an 「AZ use」 tag at its corner,
/// following it as it moves (2026-11-20): until 「직접 하기」 that window does not answer the person's pointer, so the
/// person must see which one it is. Under an application grant every visible window of that app is outlined; under a
/// whole-Mac grant, the current action's window (the window under a click, else its app's front window, or the front window
/// of the app the host's own Hands reading named with `mark`),
/// next to the per-display badge. The outline strips are click-through. The badge and the tag are not (2026-11-21): a click
/// on 「AZ use」 went through to the window controls under it and minimized the Viewer the AI was working in, so a click on
/// them now brings this bar, with who holds the Mac and 「직접 하기」, onto that display instead. Neither is placed on a
/// window's title bar (ControlBarOccupancy). A status window AppKit still shows after Control ordered it out (seen after a
/// Space switch: a tag over another Space's apps) is ordered out again on the next tick.
/// That window is the AI's until 「직접 하기」 (2026-11-21): a nearly clear shield lies directly above it in the window order —
/// not above everything, so the person may cover it with their own windows — and takes the person's clicks, scrolls and
/// drags, so the person and the AI never act in the same window. A click there brings this bar. The AI's pointer passes
/// through (ScopedOwnStatusWindows.passPointer); its Accessibility actions never reach the shield. A window raised over
/// its shield gets it back on the next tick (0.2 s).
/// Its look (a dark glass capsule) is ControlBarView; this type owns the panel, the words and the actions.
@MainActor
final class ControlBar: NSObject {
    private final class Panel: NSPanel {
        override var canBecomeKey: Bool { false }
        override var canBecomeMain: Bool { false }
    }
    static let size = ControlBarView.size
    private var panel: Panel?
    private var occupancyPanels: [CGDirectDisplayID: Panel] = [:]
    /// Per occupied window: four edge strips and the tag. Keyed by the window's CG window number.
    private var outlines: [UInt32: (edges: [Panel], tag: Panel, shield: Panel)] = [:]
    /// What to outline: every window of the granted app, or the window involved in a whole-Mac action.
    private enum OutlineSource: Equatable { case application(pid_t), window(id: UInt32, pid: pid_t) }
    private var outlineSource: OutlineSource?
    private var selectedOccupancy: String?
    private var windowOccupancies: [UInt32: String] = [:]
    private enum PrimaryTarget {
        case occupancy(String)
        case grant(id: String, person: Bool)
        case pause(until: Int64)
    }
    private var primaryTarget: PrimaryTarget?
    private struct PresentedAction: Equatable {
        let target: ScopedNativeSession.ActionTarget
        let completion: Date?
    }
    private var presentedAction: PresentedAction?
    private var presentedGrantId: String?
    private var outlineTimer: Timer?
    private static let outlineThickness: CGFloat = 3
    private static let tagSize = CGSize(width: 83, height: 28)
    private let view = ControlBarView(frame: NSRect(origin: .zero, size: ControlBarView.size))
    private var notice: (title: String, text: String, until: Date)?
    private let service: ScopedControlService

    init(service: ScopedControlService) {
        self.service = service
        super.init()
        service.updateOccupancyPresentation = { [weak self] in self?.update() }
        ScopedOwnStatusWindows.passPointer = { [weak self] points in
            guard let self else { return nil }
            let shields = self.outlines.filter { window, outline in
                self.windowOccupancies[window] == nil && outline.shield.isVisible
                    && points.contains(where: Self.globalFrame(outline.shield.frame).contains)
            }
            guard !shields.isEmpty else { return nil }
            let owners = Self.layerZeroWindows().filter { shields[$0.id] != nil }
            guard owners.count == shields.count else { throw ControlError.refuse("target-changed") }
            let protection = try ScopedPointerProtection(pids: Set(owners.map(\.pid)))
            shields.values.forEach { $0.shield.ignoresMouseEvents = true }
            return ScopedOwnStatusWindows.PointerPass(validate: { try protection.check() }, restore: {
                shields.values.forEach { $0.shield.ignoresMouseEvents = false }
                protection.stop()
            })
        }
        ScopedOwnStatusWindows.barFrame = { [weak self] in
            guard let panel = self?.panel, panel.isVisible else { return nil }
            return Self.globalFrame(panel.frame)
        }
        ScopedOwnStatusWindows.yieldBar = { [weak self] points in self?.yield(to: points) ?? false }
    }

    /// AppKit space (y up from the menu bar screen's bottom) to global top-left points (CG space), and back: the same flip.
    private static func globalFrame(_ frame: CGRect) -> CGRect {
        let mainHeight = CGDisplayBounds(CGMainDisplayID()).height
        return CGRect(x: frame.minX, y: mainHeight - frame.maxY, width: frame.width, height: frame.height)
    }

    /// The AI's pointer action is about to land on the bar (2026-12-01: Antigravity's pickers lay under it): the bar moves
    /// to the first clear place on its display (ControlBarOccupancy.yieldOrigin) and stays there for the rest of the grant,
    /// as if the person had dragged it. It is never hidden, so the person still sees that the AI holds the Mac. Not while the
    /// person is pressing its button. When no place is clear it stays, and the guard refuses the point as before.
    private func yield(to points: [CGPoint]) -> Bool {
        guard let panel, panel.isVisible, !view.primary.tracksOwnMouseDown, !points.isEmpty else { return false }
        let appKit = points.map { Self.globalFrame(CGRect(origin: $0, size: .zero)).origin }
        let center = CGPoint(x: panel.frame.midX, y: panel.frame.midY)
        guard let screen = NSScreen.screens.first(where: { $0.frame.contains(center) }) ?? NSScreen.screens.first(where: { $0.frame.intersects(panel.frame) }),
              let origin = ControlBarOccupancy.yieldOrigin(bar: panel.frame, points: appKit, visible: screen.visibleFrame) else { return false }
        panel.setFrameOrigin(origin)
        panel.orderFrontRegardless()
        ScopedControlLog.bar.notice("control bar: stepped aside for a pointer action")
        return true
    }

    /// On ownership or target changes, with the periodic tick as a fallback for window geometry.
    func update() {
        let active = service.grant.flatMap { $0.halted ? nil : $0 }
        let finishingHandoff = service.finishingHandoff
        if active?.id != presentedGrantId {
            presentedGrantId = active?.id
            outlineSource = nil; presentedAction = nil
        }
        if let active, !active.person || finishingHandoff { updateOccupancy(scope: active.scope) }
        else {
            for badge in occupancyPanels.values { badge.orderOut(nil) }
            occupancyPanels.removeAll(keepingCapacity: true)
            outlineSource = nil; presentedAction = nil
            if parkedApplications.isEmpty { clearOutlines() } else { startOutlines() }
        }
        registerStatusWindows()
        // A tick can run while AppKit tracks the click. Keep the button tied to the state shown at mouse-down.
        guard !view.primary.tracksOwnMouseDown else { return }
        view.primary.isEnabled = !finishingHandoff
        if let held = displayedOccupancy {
            let panel = self.panel ?? make()
            primaryTarget = .occupancy(held.id)
            view.primary.requiresPhysicalHandBack = false
            view.stop.isHidden = true
            let target = scopeName(.application(held.application))
            view.show(tone: .agent, title: ControlBarText.title(.agent), detail: "\(target) · Live 점유 중",
                      notice: false, primary: ControlBarText.primary(.agent))
            present(panel)
            return
        }
        guard let grant = active else {
            if let seconds = service.pauseSecondsLeft { showPaused(seconds) } else { hide() }
            return
        }
        let panel = self.panel ?? make()
        primaryTarget = .grant(id: grant.id, person: grant.person)
        view.stop.isHidden = false
        let owner: ControlBarOwner = grant.person ? .person : .agent
        var title = ControlBarText.title(owner)
        let detail: String
        let showsNotice: Bool
        if finishingHandoff {
            title = "제어권 넘기는 중"
            detail = "보낸 입력을 정리하고 있습니다."
            showsNotice = false
        } else if owner == .person, let notice, notice.until > Date() { title = notice.title; detail = notice.text; showsNotice = true }
        else {
            notice = nil
            showsNotice = false
            let seconds = service.lastAction.map { max(0, Int(Date().timeIntervalSince($0.at))) }
            let description = ControlBarText.detail(owner, scope: scopeName(grant.scope),
                                                      lastOperation: service.lastAction?.operation, secondsAgo: seconds)
            let source = owner == .agent ? ControlBarText.remoteSource(callerLane: grant.caller.lane, label: grant.label) : nil
            detail = source.map { "\($0) · \(description)" } ?? description
        }
        view.primary.requiresPhysicalHandBack = owner == .person
        view.show(tone: owner == .agent ? .agent : .person, title: title, detail: detail,
                  notice: showsNotice, primary: ControlBarText.primary(owner))
        present(panel)
    }

    private var parkedApplications: [ScopedApplicationOccupancy] {
        let active = service.grant.flatMap { $0.halted ? nil : $0.scope }
        return service.applicationOccupancies.values.filter {
            !$0.person && active != .application($0.application)
                && ProcessGeneration.start($0.application.pid).map(String.init) == $0.application.processStart
        }.sorted { $0.id < $1.id }
    }

    private var displayedOccupancy: ScopedApplicationOccupancy? {
        let parked = parkedApplications
        if let selectedOccupancy, let selected = parked.first(where: { $0.id == selectedOccupancy }) {
            return selected
        }
        return service.grant.map { !$0.halted } == true ? nil : parked.first
    }

    /// The person's 「중단」 paused the standing allowance: no grant, nothing approved by itself until the time runs out or
    /// the person presses 「다시 맡기기」 here. There is nothing left to stop, so the stop button is hidden.
    private func showPaused(_ seconds: Int) {
        let panel = self.panel ?? make()
        primaryTarget = service.activePause.map { .pause(until: $0.until) }
        let title: String, detail: String, showsNotice: Bool
        if let notice, notice.until > Date() { title = notice.title; detail = notice.text; showsNotice = true }
        else { notice = nil; title = ControlBarText.pausedTitle; detail = ControlBarText.pausedDetail(secondsLeft: seconds); showsNotice = false }
        view.primary.requiresPhysicalHandBack = true
        view.stop.isHidden = true
        view.show(tone: .person, title: title, detail: detail, notice: showsNotice, primary: ControlBarText.resume)
        present(panel)
    }

    private func present(_ panel: Panel) {
        if panel.level != .statusBar { panel.level = .statusBar }
        if !panel.isVisible { appear(panel) }
        keepOnScreen(panel)
        sweepStrays()
        // Every tick, not only when hidden: another app's window at the same level ordered later covers it otherwise.
        panel.orderFrontRegardless()
        registerStatusWindows()
    }

    /// The engine exempts only these, its own status-level windows, from the overlay check.
    private func registerStatusWindows() {
        let outlinePanels = outlines.values.flatMap { $0.edges + [$0.tag] }
        let statusPanels = [panel].compactMap { $0 } + Array(occupancyPanels.values) + outlinePanels
        let visible = statusPanels.filter { $0.isVisible && $0.windowNumber > 0 }
        ScopedOwnStatusWindows.ids = Set(visible.map { UInt32($0.windowNumber) })
        ScopedOwnStatusWindows.clickThroughIDs = Set(visible.filter(\.ignoresMouseEvents).map { UInt32($0.windowNumber) })
        ScopedOwnStatusWindows.shieldIDs = Set(outlines.values.map(\.shield).filter { $0.isVisible && $0.windowNumber > 0 }.map { UInt32($0.windowNumber) })
    }

    /// The bar stays wholly on a display, even after the display it was on went away.
    private func keepOnScreen(_ panel: NSPanel) {
        let center = CGPoint(x: panel.frame.midX, y: panel.frame.midY)
        guard let screen = NSScreen.screens.first(where: { $0.frame.contains(center) }) ?? NSScreen.screens.first(where: { $0.frame.intersects(panel.frame) }) ?? NSScreen.screens.first else { return }
        let placed = ControlBarOccupancy.onScreen(panel.frame, visible: screen.visibleFrame)
        if placed.origin != panel.frame.origin { panel.setFrameOrigin(placed.origin) }
    }

    /// Orders out any of these status panels that is on screen but no longer wanted.
    private func sweepStrays() {
        var wanted = Set(occupancyPanels.values.map(\.windowNumber))
        for outline in outlines.values { wanted.formUnion((outline.edges + [outline.tag, outline.shield]).map(\.windowNumber)) }
        if let panel { wanted.insert(panel.windowNumber) }
        let own = ProcessInfo.processInfo.processIdentifier
        let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
        for window in info where (window[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == own {
            guard let number = (window[kCGWindowNumber as String] as? NSNumber)?.intValue, !wanted.contains(number),
                  let stray = NSApp.window(withWindowNumber: number) as? Panel else { continue }
            stray.orderOut(nil)
        }
    }

    /// A click on a badge or tag: the bar comes onto that display, where the person can read who holds the Mac and take it.
    private func revealBar(near point: NSPoint, window: UInt32? = nil) {
        selectedOccupancy = window.flatMap { windowOccupancies[$0] }
        update()
        guard let panel, panel.isVisible else { return }
        let screen = NSScreen.screens.first(where: { $0.frame.contains(point) }) ?? NSScreen.main
        if let screen, !screen.frame.intersects(panel.frame) {
            let visible = screen.visibleFrame
            panel.setFrameOrigin(NSPoint(x: visible.midX - panel.frame.width / 2, y: visible.minY + 18))
        }
        keepOnScreen(panel)
        panel.orderFrontRegardless()
        guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else { return }
        panel.alphaValue = 0.3
        NSAnimationContext.runAnimationGroup { context in
            context.duration = 0.35
            panel.animator().alphaValue = 1
        }
    }

    /// Title bars of the other apps' windows on screen, in AppKit space: where the badge must not sit.
    private static func titleBars() -> [CGRect] {
        let own = ProcessInfo.processInfo.processIdentifier
        let mainHeight = CGDisplayBounds(CGMainDisplayID()).height
        return layerZeroWindows().filter { $0.pid != own && $0.bounds.width >= 40 && $0.bounds.height >= 40 }.map {
            CGRect(x: $0.bounds.minX, y: mainHeight - $0.bounds.minY - ControlBarOccupancy.titleBand,
                   width: $0.bounds.width, height: ControlBarOccupancy.titleBand)
        }
    }

    private func updateOccupancy(scope: ScopeApprovalScope) {
        let displays = NSScreen.screens.compactMap { screen -> (CGDirectDisplayID, NSScreen)? in
            guard let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else { return nil }
            return (number.uint32Value, screen)
        }
        if case .application(let app) = scope {
            // The occupied windows carry the mark; the display corner badge is for a whole-desktop grant.
            for panel in occupancyPanels.values { panel.orderOut(nil) }
            occupancyPanels.removeAll(keepingCapacity: true)
            outlineSource = .application(app.pid)
            startOutlines()
            return
        }
        let action: PresentedAction? = if let target = service.activeActionTarget {
            PresentedAction(target: target, completion: nil)
        } else if let shown = service.shownTarget {
            // The last action's window, or the app the call's Hands read after it (a reading marks it too, 2026-12-20).
            PresentedAction(target: shown.target, completion: shown.at)
        } else { nil }
        if presentedAction != action || outlineSource == nil {
            outlineSource = action.flatMap { resolveWindow($0.target) }
            presentedAction = action
        }
        if outlineSource != nil || !parkedApplications.isEmpty { startOutlines() } else { clearOutlines() }
        let active = ControlBarOccupancy.displayIDs(displays: displays.map { ($0.0, CGDisplayBounds($0.0)) }, windows: nil)
        let titleBars = active.isEmpty ? [] : Self.titleBars()
        for id in Array(occupancyPanels.keys) where !active.contains(id) {
            occupancyPanels.removeValue(forKey: id)?.orderOut(nil)
        }
        for (id, screen) in displays where active.contains(id) {
            let indicator = occupancyPanels[id] ?? makeOccupancyPanel()
            occupancyPanels[id] = indicator
            let current = indicator.isVisible ? indicator.frame.origin : nil
            let origin = ControlBarOccupancy.badgeOrigin(visible: screen.visibleFrame, size: indicator.frame.size,
                                                         titleBars: titleBars, current: current)
            if indicator.frame.origin != origin { indicator.setFrameOrigin(origin) }
            indicator.orderFrontRegardless()
        }
    }

    private func hideOccupancy() {
        for panel in occupancyPanels.values { panel.orderOut(nil) }
        occupancyPanels.removeAll(keepingCapacity: true)
        hideOutlines()
    }

    private func startOutlines() {
        refreshOutlines()
        guard outlineTimer == nil else { return }
        let timer = Timer(timeInterval: 0.2, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.refreshOutlines(); self?.registerStatusWindows() }
        }
        RunLoop.main.add(timer, forMode: .common)
        outlineTimer = timer
    }

    private static func layerZeroWindows() -> [(id: UInt32, pid: Int32, bounds: CGRect)] {
        let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        return info.compactMap { window in
            guard (window[kCGWindowLayer as String] as? NSNumber)?.intValue == 0,
                  let pid = (window[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
                  let number = (window[kCGWindowNumber as String] as? NSNumber)?.uint32Value,
                  let raw = window[kCGWindowBounds as String] as? [String: Any],
                  let bounds = CGRect(dictionaryRepresentation: raw as CFDictionary) else { return nil }
            return (number, pid, bounds)
        }
    }

    private func resolveWindow(_ target: ScopedNativeSession.ActionTarget) -> OutlineSource? {
        let pid: pid_t?, point: CGPoint?
        switch target { case .application(let p): pid = p; point = nil; case .point(let location, let p): pid = p; point = location }
        return ControlBarOccupancy.targetWindow(Self.layerZeroWindows(), pid: pid, point: point,
                                                own: ProcessInfo.processInfo.processIdentifier)
            .map { .window(id: $0.id, pid: $0.pid) }
    }

    private func hideOutlines() {
        outlineSource = nil; presentedAction = nil
        clearOutlines()
    }

    private func clearOutlines() {
        outlineTimer?.invalidate(); outlineTimer = nil
        for outline in outlines.values { (outline.edges + [outline.tag, outline.shield]).forEach { $0.orderOut(nil) } }
        outlines.removeAll(keepingCapacity: true)
        windowOccupancies.removeAll(keepingCapacity: true)
        ScopedOwnStatusWindows.shieldIDs = []
    }

    /// Re-reads the app's visible windows and moves each outline onto its window. CG bounds are top-left based; the
    /// panels are placed in AppKit's space, flipped against the main display's height.
    private func refreshOutlines() {
        let all = Self.layerZeroWindows()
        let order = all.map(\.id)
        let mainHeight = CGDisplayBounds(CGMainDisplayID()).height
        var chosen: [(id: UInt32, bounds: CGRect)]
        switch outlineSource {
        case .application(let pid)?:
            chosen = ControlBarOccupancy.outlinedWindows(all.filter { $0.pid == pid }.map { ($0.id, $0.bounds) })
        case .window(let id, let pid)?:
            // Keep the mark tied to the observed window when it moves or returns to this Space.
            chosen = all.filter { $0.id == id && $0.pid == pid }.map { ($0.id, $0.bounds) }
        case nil: chosen = []
        }
        windowOccupancies.removeAll(keepingCapacity: true)
        for held in parkedApplications {
            let windows = ControlBarOccupancy.outlinedWindows(all.filter { $0.pid == held.application.pid }.map { ($0.id, $0.bounds) })
            for window in windows { windowOccupancies[window.id] = held.id }
            chosen.append(contentsOf: windows)
        }
        let windows = chosen.map { (id: $0.id, bounds: CGRect(x: $0.bounds.minX, y: mainHeight - $0.bounds.maxY,
                                                             width: $0.bounds.width, height: $0.bounds.height)) }
        let live = Set(windows.map(\.id))
        for id in Array(outlines.keys) where !live.contains(id) {
            if let gone = outlines.removeValue(forKey: id) { (gone.edges + [gone.tag, gone.shield]).forEach { $0.orderOut(nil) } }
        }
        for window in windows {
            let center = CGPoint(x: window.bounds.midX, y: window.bounds.midY)
            let visible = (NSScreen.screens.first { $0.frame.contains(center) } ?? NSScreen.main)?.visibleFrame ?? .zero
            let ring = ControlBarOccupancy.outline(window: window.bounds, visible: visible,
                                                   thickness: Self.outlineThickness, tag: Self.tagSize)
            let outline = outlines[window.id] ?? (edges: (0..<4).map { _ in makeEdgePanel() },
                                                  tag: makeOutlineTag(window: window.id), shield: makeShieldPanel(window: window.id))
            outlines[window.id] = outline
            // The shield covers the held window exactly; the edges ring it and the tag names it. All of them stay directly
            // above it and never above the person's windows (ControlBarOccupancy.outlineNeedsOrdering).
            if outline.shield.frame != window.bounds { outline.shield.setFrame(window.bounds, display: false) }
            for (panel, frame) in zip(outline.edges, ring.edges) where panel.frame != frame { panel.setFrame(frame, display: false) }
            if let tag = ring.tag {
                if outline.tag.frame.origin != tag.origin { outline.tag.setFrameOrigin(tag.origin) }
            } else { outline.tag.orderOut(nil) }
            let marks = outline.edges + (ring.tag == nil ? [] : [outline.tag])
            if ControlBarOccupancy.outlineNeedsOrdering(order, window: window.id, shield: UInt32(max(0, outline.shield.windowNumber)),
                                                        marks: marks.map { UInt32(max(0, $0.windowNumber)) }) {
                // Each lands directly above the held window, so the shield, ordered last, ends nearest it.
                for mark in marks { mark.order(.above, relativeTo: Int(window.id)) }
                outline.shield.order(.above, relativeTo: Int(window.id))
            }
        }
    }

    private func makeEdgePanel() -> Panel {
        let edge = Panel(contentRect: NSRect(x: 0, y: 0, width: 1, height: 1), styleMask: [.borderless, .nonactivatingPanel],
                         backing: .buffered, defer: false)
        // The ordinary level, directly above the held window (refreshOutlines): the person's windows cover it.
        edge.level = .normal
        edge.hidesOnDeactivate = false
        edge.ignoresMouseEvents = true
        edge.isReleasedWhenClosed = false
        edge.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
        edge.isOpaque = true
        edge.hasShadow = false
        edge.backgroundColor = ControlBarView.Palette.green
        edge.setAccessibilityElement(false)
        return edge
    }

    /// Nearly clear (a fully clear window lets clicks through), the size of the held window, at the ordinary level.
    private func makeShieldPanel(window: UInt32) -> Panel {
        let shield = Panel(contentRect: NSRect(x: 0, y: 0, width: 1, height: 1), styleMask: [.borderless, .nonactivatingPanel],
                           backing: .buffered, defer: false)
        shield.level = .normal
        shield.hidesOnDeactivate = false
        shield.ignoresMouseEvents = false
        shield.isReleasedWhenClosed = false
        shield.collectionBehavior = [.ignoresCycle, .transient]
        shield.isOpaque = false
        shield.hasShadow = false
        shield.backgroundColor = NSColor(white: 0, alpha: 0.01)
        shield.setAccessibilityElement(false)
        let view = ShieldView(frame: NSRect(x: 0, y: 0, width: 1, height: 1))
        view.autoresizingMask = [.width, .height]
        view.pressed = { [weak self, weak shield] point in
            guard let self, let shield else { return }
            self.revealBar(near: NSPoint(x: shield.frame.minX + point.x, y: shield.frame.minY + point.y), window: window)
        }
        shield.contentView = view
        return shield
    }

    /// The 「AZ use」 tag beside a held window: the badge, at the ordinary level directly above that window.
    private func makeOutlineTag(window: UInt32) -> Panel {
        let tag = makeOccupancyPanel(window: window)
        tag.level = .normal
        return tag
    }

    private func makeOccupancyPanel(window: UInt32? = nil) -> Panel {
        let bounds = NSRect(x: 0, y: 0, width: 83, height: 28)
        let badge = Panel(contentRect: bounds, styleMask: [.borderless, .nonactivatingPanel],
                          backing: .buffered, defer: false)
        badge.level = .statusBar
        badge.hidesOnDeactivate = false
        badge.ignoresMouseEvents = false
        badge.isReleasedWhenClosed = false
        badge.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
        badge.isOpaque = false
        badge.backgroundColor = .clear
        badge.setAccessibilityElement(false)
        let background = BadgeView(frame: bounds)
        background.pressed = { [weak self, weak badge] in
            guard let self, let badge else { return }
            self.revealBar(near: NSPoint(x: badge.frame.midX, y: badge.frame.midY), window: window)
        }
        background.wantsLayer = true
        background.layer?.cornerRadius = 14
        background.layer?.backgroundColor = NSColor(srgbRed: 0.11, green: 0.44, blue: 0.27, alpha: 1).cgColor
        let dot = NSView(frame: NSRect(x: 10, y: 10, width: 8, height: 8))
        dot.wantsLayer = true
        dot.layer?.cornerRadius = 4
        dot.layer?.backgroundColor = ControlBarView.Palette.green.cgColor
        dot.setAccessibilityElement(false)
        let label = NSTextField(labelWithString: ControlBarText.agentTitle)
        label.frame = NSRect(x: 25, y: 5, width: 49, height: 18)
        label.font = .systemFont(ofSize: 13, weight: .semibold)
        label.textColor = .white
        label.setAccessibilityElement(false)
        background.addSubview(dot)
        background.addSubview(label)
        badge.contentView = background
        return badge
    }

    private func hide() {
        primaryTarget = nil
        panel?.orderOut(nil)
        hideOccupancy()
        sweepStrays()
        ScopedOwnStatusWindows.ids = []
        ScopedOwnStatusWindows.clickThroughIDs = []
    }

    private func scopeName(_ scope: ScopeApprovalScope) -> String {
        switch scope {
        case .desktop: return "전체 Mac"
        case .application(let app): return NSRunningApplication(processIdentifier: app.pid)?.localizedName ?? app.bundleId
        }
    }

    private func make() -> Panel {
        let panel = Panel(contentRect: NSRect(origin: .zero, size: Self.size),
                          styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        // Above other apps' floating panels: on 1호 (2026-10-31) ChatGPT's 1138×2009 window at the floating level (3)
        // sat in front of this bar for a whole grant, so the person never saw 「직접 하기」.
        // `isFloatingPanel = true` resets the level to floating, so the level comes after it (1637 on 1호 shipped the bar
        // at layer 3 that way, still behind ChatGPT).
        panel.isFloatingPanel = true
        panel.level = .statusBar
        panel.hidesOnDeactivate = false
        panel.isMovableByWindowBackground = true
        panel.isReleasedWhenClosed = false
        panel.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
        panel.backgroundColor = .clear
        panel.isOpaque = false
        // The shadow follows the capsule's own alpha; it is computed again once the glass has drawn (appear).
        panel.hasShadow = true
        panel.appearance = NSAppearance(named: .darkAqua)

        view.primary.refusedAccessibilityPress = { [weak self] in
            guard let self, self.service.grant?.person == true || self.pausedBar else { return }
            self.notice = (ControlBarText.handBackRefusedTitle, ControlBarText.handBackRefused, Date().addingTimeInterval(4))
            self.update()
        }
        view.primary.target = self
        view.primary.action = #selector(primaryPressed)
        view.stop.target = self
        view.stop.action = #selector(stopPressed)
        view.stop.label = ControlBarText.stop
        panel.contentView = view
        panel.setAccessibilityLabel("AgentsToZ Control 제어 막대")
        self.panel = panel
        return panel
    }

    /// Bottom centre of the menu bar screen, above the Dock, fading in. The person may drag it; it then stays where they
    /// put it until the grant ends.
    private func appear(_ panel: NSPanel) {
        guard let screen = NSScreen.screens.first else { return }
        let visible = screen.visibleFrame
        panel.setFrameOrigin(NSPoint(x: visible.midX - Self.size.width / 2, y: visible.minY + 18))
        panel.alphaValue = 0
        panel.orderFrontRegardless()
        panel.invalidateShadow()
        NSAnimationContext.runAnimationGroup { context in
            context.duration = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 0 : 0.2
            panel.animator().alphaValue = 1
        } completionHandler: { [weak panel] in
            MainActor.assumeIsolated { panel?.invalidateShadow() }
        }
    }

    /// Whether the bar shows the paused allowance (no live grant, a pause running).
    private var pausedBar: Bool { (service.grant.map { $0.halted } ?? true) && service.pauseSecondsLeft != nil }

    @objc private func primaryPressed() {
        if case .occupancy(let id) = primaryTarget {
            service.takeBackApplication(id)
            selectedOccupancy = nil
            update()
            return
        }
        // One line per press, so a report that the bar did nothing can be told apart from a click that never reached it.
        ScopedControlLog.bar.notice("control bar: primary pressed owner=\(self.service.grant.map { $0.halted ? "halted" : $0.person ? "person" : "agent" } ?? "none", privacy: .public)")
        if case .pause(let until) = primaryTarget, pausedBar, service.activePause?.until == until {
            let refusal = Self.handBackRefusal(NSApp.currentEvent, bar: panel, button: view.primary)
            if !service.resumeStanding(click: refusal), refusal != nil {
                notice = (ControlBarText.handBackRefusedTitle, ControlBarText.resumeRefused, Date().addingTimeInterval(4))
            }
            update(); return
        }
        guard case .grant(let id, let person) = primaryTarget,
              let grant = service.grant, grant.id == id, grant.person == person, !grant.halted else { update(); return }
        if !grant.person { service.handToPerson(); update(); return }
        let refusal = Self.handBackRefusal(NSApp.currentEvent, bar: panel, button: view.primary)
        if !service.handToAgent(click: refusal), refusal != nil {
            notice = (ControlBarText.handBackRefusedTitle, ControlBarText.handBackRefused, Date().addingTimeInterval(4))
        }
        update()
    }
    @objc private func stopPressed() { service.stop(); update() }

    /// What the bar can read about the click that ran the button (ControlBarClick decides).
    static func handBackRefusal(_ event: NSEvent?, bar: NSWindow?, button: ControlBarView.PillButton) -> String? {
        guard let event, let bar, let cg = event.cgEvent else { return "not-a-bar-click" }
        let source = cg.getIntegerValueField(.eventSourceUnixProcessID)
        let poster = source > 0 && source <= Int64(Int32.max) ? poster(pid: pid_t(source)) : nil
        // Calibration for real devices (hardware, remote desktop): the posting process and its signing name only.
        ScopedControlLog.bar.notice("control bar: hand-back click source=\(source, privacy: .public) poster=\(poster?.identifier ?? "-", privacy: .public) apple=\(poster?.apple ?? false, privacy: .public)")
        return ControlBarClick.handBackRefusal(
            isMouseUp: event.type == .leftMouseUp, inBar: event.window === bar,
            ownMouseDown: button.tracksOwnMouseDown,
            inButton: button.bounds.contains(button.convert(event.locationInWindow, from: nil)), clickCount: event.clickCount,
            ageSeconds: ProcessInfo.processInfo.systemUptime - event.timestamp,
            sourcePid: source, userData: cg.getIntegerValueField(.eventSourceUserData),
            ownPid: Int64(ProcessInfo.processInfo.processIdentifier), syntheticTag: ScopedSyntheticEvents.tag,
            poster: poster)
    }

    /// The posting process's signing identity, strictly validated; nil when it cannot be read or proven.
    static func poster(pid: pid_t) -> ControlBarPoster? {
        var code: SecCode?
        guard SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid: pid] as CFDictionary, [], &code) == errSecSuccess,
              let code, SecCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), nil) == errSecSuccess else { return nil }
        var staticCode: SecStaticCode?
        guard SecCodeCopyStaticCode(code, [], &staticCode) == errSecSuccess, let staticCode else { return nil }
        var info: CFDictionary?
        guard SecCodeCopySigningInformation(staticCode, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
              let fields = info as? [String: Any], let identifier = fields[kSecCodeInfoIdentifier as String] as? String else { return nil }
        var requirement: SecRequirement?
        let apple = SecRequirementCreateWithString("anchor apple" as CFString, [], &requirement) == errSecSuccess && requirement != nil &&
            SecCodeCheckValidity(code, [], requirement) == errSecSuccess
        return ControlBarPoster(identifier: identifier, team: fields[kSecCodeInfoTeamIdentifier as String] as? String, apple: apple)
    }
}

/// The 「AZ use」 badge and tag: a click (or VoiceOver's press) on it is its own, never the window's beneath it.
private final class BadgeView: NSView {
    var pressed: () -> Void = {}
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { frame.contains(point) ? self : nil }
    override func mouseDown(with event: NSEvent) {}
    override func mouseUp(with event: NSEvent) {
        if bounds.contains(convert(event.locationInWindow, from: nil)) { pressed() }
    }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .pointingHand) }
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { .button }
    override func accessibilityLabel() -> String? { "\(ControlBarText.agentTitle): AI가 이 Mac을 사용 중. 누르면 제어 막대를 보여 줍니다" }
    override func accessibilityPerformPress() -> Bool { pressed(); return true }
}

/// Takes the person's pointer in a window the AI holds: nothing reaches the app, and a click brings the control bar.
private final class ShieldView: NSView {
    var pressed: (NSPoint) -> Void = { _ in }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { frame.contains(point) ? self : nil }
    override func mouseDown(with event: NSEvent) {}
    override func mouseDragged(with event: NSEvent) {}
    override func mouseUp(with event: NSEvent) { pressed(convert(event.locationInWindow, from: nil)) }
    override func rightMouseDown(with event: NSEvent) {}
    override func rightMouseUp(with event: NSEvent) {}
    override func otherMouseDown(with event: NSEvent) {}
    override func otherMouseUp(with event: NSEvent) {}
    override func scrollWheel(with event: NSEvent) {}
    override func magnify(with event: NSEvent) {}
    override func resetCursorRects() { addCursorRect(bounds, cursor: .operationNotAllowed) }
    override func isAccessibilityElement() -> Bool { false }
}
