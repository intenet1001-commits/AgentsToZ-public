import SwiftUI

@main struct AgentsToZMobileApp: App {
    // push hook: notifications and remote stop (ScreenPushRegistration.swift); does nothing without a push endpoint.
    @UIApplicationDelegateAdaptor(ScreenPushAppDelegate.self) private var screenPush

    var body: some Scene {
        // push hook. It only watches for a tapped notification: the stop choices are raised in a window of their own
        // (`ScreenPushTapWindow`), because this root is nearly always presenting the workspace cover already.
        WindowGroup { RemoteHomeView().screenPushTaps() }
    }
}
