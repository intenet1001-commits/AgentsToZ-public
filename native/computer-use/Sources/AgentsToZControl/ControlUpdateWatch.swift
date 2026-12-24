import ComputerUseApproval
import ComputerUseControlCore
import Foundation
import os

/// Notices the newer signed Control the main app swapped into the path this process was launched from, without
/// stopping it (src-tauri/src/screen_helper.rs `replace_while_running`, ControlBundleUpdate.swift). It reads one small
/// regular file every 30 seconds and checks a signature only when that file names a higher version. It never opens,
/// copies or runs anything: the restart itself is ControlApp's `exit(0)` once nothing would be lost.
@MainActor final class ControlUpdateWatch {
    static let shared = ControlUpdateWatch()
    /// `log show --predicate 'subsystem == "com.intenet.agentstozbycs.control" AND category == "update"'` says why a
    /// ready update has not started: reason names and the last work operation's name only.
    static let log = Logger(subsystem: "com.intenet.agentstozbycs.control", category: "update")
    private var lastReasons: [String] = []
    private var lastWaived = 0
    private var lastLogged: TimeInterval = -.infinity
    private let bundleURL = Bundle.main.bundleURL
    private var runningVersion: String?
    private var ticks = 0
    private(set) var updateReady = false

    /// Called first thing in `main`, before the main app could swap the files: the version this process runs.
    func recordLaunch() {
        runningVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
    }

    /// Once when the reasons or the waived count change and at most once a minute while they stay the same. `waived`: idle
    /// grants of the standing allowance the restart would end (a count only, 2026-12-13).
    func noteWaiting(_ reasons: [String], lastWork: String?, waived: Int) {
        let now = ProcessInfo.processInfo.systemUptime
        guard reasons != lastReasons || waived != lastWaived || now - lastLogged >= 60 else { return }
        lastReasons = reasons; lastWaived = waived; lastLogged = now
        Self.log.notice("update: ready, waiting for \(reasons.joined(separator: ","), privacy: .public); last work \(lastWork ?? "none", privacy: .public); idle standing grants waived \(waived, privacy: .public)")
    }

    func tick() {
        guard !updateReady, let running = runningVersion else { return }
        ticks += 1
        guard ticks >= ControlBundleUpdate.checkEveryTicks else { return }
        ticks = 0
        let plist = bundleURL.appendingPathComponent("Contents/Info.plist")
        guard let values = try? plist.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey]),
              values.isRegularFile == true, values.isSymbolicLink != true,
              let size = values.fileSize, size > 0, size <= ControlBundleUpdate.infoPlistLimit,
              let data = try? Data(contentsOf: plist, options: .uncached),
              let installed = ControlBundleUpdate.bundleVersion(infoPlist: data),
              ControlBundleUpdate.isNewer(installed: installed, than: running) else { return }
        // Only Control signed by the team's Developer ID counts: anything else at this path is never started into.
        guard HelperSigning.bundle(at: bundleURL, satisfies: HelperSigning.requirement(identifier: HelperSigning.helperIdentifier)) else { return }
        updateReady = true
        Self.log.notice("update: installed \(installed, privacy: .public) is newer than running \(running, privacy: .public)")
    }
}
