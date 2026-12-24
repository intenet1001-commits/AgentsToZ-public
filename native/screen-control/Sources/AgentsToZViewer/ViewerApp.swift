#if os(macOS)
import AppKit
import ScreenControlCore

// AgentsToZ Viewer's application (docs/design/mac-to-mac-2026-11-01/DESIGN.md 5.1). It has no entry point but a person
// opening it: no URL types, documents, Services, AppleScript or XPC, and it reads no command-line argument (SR-32). A
// session ends at once when this Mac locks, sleeps or switches users, and nothing reconnects by itself.

@MainActor
final class ViewerAppDelegate: NSObject, NSApplicationDelegate {
    private var list: TargetListController?
    private var community: ViewerCommunityAccount?
    /// Set instead of the list when this is the copy carried inside an app and a signed installed copy exists
    /// (ViewerInstallPlace): nothing else of the Viewer starts.
    private var handOff: ViewerHandOffWindow?
    private var observers: [(NotificationCenter, NSObjectProtocol)] = []
    /// A runtime-marked Viewer's watch over its launch configuration (B7); nil in a sealed or unmarked Viewer.
    private var communityTrustWatch: Task<Void, Never>?

    /// Until when this launch stays behind the person's work: the reopen of an update AgentsToZ Use pressed while the
    /// person was in another app (ViewerUpdateCheck). The main app opens it with activation; it hands that straight back.
    private var behindUntil: Date?
    /// The app that was in front when AgentsToZ Use pressed the update; activation goes back to it.
    private var personApp: NSRunningApplication?

    func applicationDidFinishLaunching(_ notification: Notification) {
        if let behind = ViewerUpdateCheck.takeReopenBehind() {
            behindUntil = Date().addingTimeInterval(10)
            personApp = behind.personApplication()
            let center = NotificationCenter.default
            observers.append((center, center.addObserver(forName: NSApplication.didBecomeActiveNotification, object: NSApp, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.stayBehindIfReopenedForAI() }
            }))
        }
        NSApp.mainMenu = Self.mainMenu()
        if ViewerInstallPlace.current() != nil {
            let window = ViewerHandOffWindow(mainAppRunning: ViewerInstallPlace.mainAppRunning())
            handOff = window
            window.show()
            return
        }
        // A runtime-marked Viewer first asks Screen which anchor it confirmed (C4, at most two seconds), so the Viewer's own
        // pin is in place before the launch configuration is fixed. A sealed or unmarked Viewer asks nothing and starts now.
        guard ViewerAnchorPin.runtime() else { return finishLaunching() }
        Task { @MainActor [weak self] in
            _ = await ViewerAnchorPin.adopt()
            self?.finishLaunching()
        }
    }

    private func finishLaunching() {
        // A runtime-marked Viewer fixes its community configuration now, before the account below reads it (B7).
        let communityTrust = ViewerCommunityTrustLaunch.freeze()
        let community = ViewerCommunityAccount()
        self.community = community
        if let communityTrust { communityTrustWatch = ViewerCommunityTrustLaunch.watch(communityTrust, account: community) }
        let list = TargetListController(ledger: ViewerTargetsLedger(backend: KeychainTargets()), communityAccount: community)
        self.list = list
        HumanActions.shared.refused = { [weak self] reason in self?.tellNotInFront(reason) }
        watchSessionGuards()
        // A management Mac shows each new registration request (CommunityApprovalGuide): the Dock icon counts them and
        // bounces once; the window's banner opens the review. No system notification, which would be another way in.
        community.announceRequests = { _ in NSApp.requestUserAttention(.informationalRequest) }
        revealKeyboardShortcut(in: list, showListIfAbsent: true)
        community.watchRegistrationRequests()
        // LaunchServices' activate choice is respected; Screen may prepare only the signed directory in the background.
    }

    private func stayBehindIfReopenedForAI() {
        guard let until = behindUntil else { return }
        guard Date() < until else { behindUntil = nil; personApp = nil; return }
        if NSApp.isActive {
            // `deactivate()` alone kept the Viewer active on macOS 26 (ViewerReopenBehind): hand it to the person's app.
            if let app = personApp, !app.isTerminated {
                NSApp.yieldActivation(to: app)
                app.activate(from: .current, options: [])
            } else {
                NSApp.deactivate()
            }
        }
        for window in NSApp.windows where window.isVisible { window.orderBack(nil) }
    }

    /// The carried copy's window closing ends it, so it never stays behind as a second Viewer.
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { handOff != nil }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        if let handOff { handOff.show(); return false }
        guard let list else { return false }
        revealKeyboardShortcut(in: list, showListIfAbsent: true)
        return false
    }

    private func revealKeyboardShortcut(in list: TargetListController, showListIfAbsent: Bool) {
        Task { [weak self, weak list] in
            guard let list else { return }
            // The signed main app can request presentation only; a lock or sleep cancels the pending reveal.
            guard let shortcut = try? await list.prepareScreenSelection(using: ViewerMainSelection.takeKeyboardShortcut) else { return }
            if shortcut { list.showKeyboardShortcut() }
            else if showListIfAbsent { list.show(); self?.stayBehindIfReopenedForAI() }
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        communityTrustWatch?.cancel()
        community?.stop()
        list?.endAll()
        for (center, observer) in observers { center.removeObserver(observer) }
    }

    /// A control ran by anything but this Mac's hardware: say so where the person looks.
    private func tellNotInFront(_ reason: ScreenInputRefusal) {
        if let key = list?.keySession() {
            key.showNotInFront()
        } else {
            list?.tellNotInFront(reason)
        }
    }

    /// This Mac's lock, sleep and fast user switch end the session, and call off a connection still in progress
    /// (DESIGN 5.1 세션 경비). The display going to sleep counts as sleep; while B's picture is on screen it does not
    /// sleep from idleness (SessionWindow.swift), so only a display put to sleep on purpose, or a hidden window left
    /// alone, ends the session that way.
    private func watchSessionGuards() {
        let workspace = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.willSleepNotification, NSWorkspace.screensDidSleepNotification,
                     NSWorkspace.sessionDidResignActiveNotification] {
            observers.append((workspace, workspace.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.list?.guardTripped() }
            }))
        }
        let distributed = DistributedNotificationCenter.default()
        observers.append((distributed, distributed.addObserver(forName: Notification.Name("com.apple.screenIsLocked"), object: nil,
                                                               queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.list?.guardTripped() }
        }))
    }

    /// Quit and Close only: both end a session, which needs no proof (DESIGN 10절: lowering is immediate from anywhere).
    private static func mainMenu() -> NSMenu {
        let menu = NSMenu()
        let appItem = NSMenuItem()
        let appMenu = NSMenu(title: "AgentsToZ Viewer")
        appMenu.addItem(NSMenuItem(title: "AgentsToZ Viewer 끝내기", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"))
        appItem.submenu = appMenu
        menu.addItem(appItem)
        let windowItem = NSMenuItem()
        let windowMenu = NSMenu(title: "윈도우")
        windowMenu.addItem(NSMenuItem(title: "닫기", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w"))
        windowItem.submenu = windowMenu
        menu.addItem(windowItem)
        // AppKit lists every open window here (each titled with its Mac), so several Macs are one click apart (Revision 7).
        NSApp.windowsMenu = windowMenu
        return menu
    }
}
#endif
