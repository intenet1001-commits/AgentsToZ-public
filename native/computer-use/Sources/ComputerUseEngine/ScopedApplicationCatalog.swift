import AppKit
import ComputerUseApproval
import ComputerUseControlCore
import Foundation

/// Read-only identities for the person's application picker. It does not authorize control or launch an app.
public enum ScopedApplicationCatalog {
    @MainActor public static func identity(pid: Int32) throws -> ScopeApplicationIdentity {
        guard let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated,
              app.activationPolicy == .regular, let bundle = app.bundleIdentifier,
              !ScopedProtectedTargets.refuses(bundleId: bundle), let start = ProcessGeneration.start(pid) else {
            throw ControlError.refuse("target-unavailable")
        }
        let signature = try ComputerUseEngine.signature(pid)
        let identity = ScopeApplicationIdentity(bundleId: bundle, teamId: signature.team, codeHash: signature.hash,
                                                pid: pid, processStart: String(start))
        guard ComputerUseScopeApproval.validApplication(identity), ProcessGeneration.start(pid) == start,
              !app.isTerminated else { throw ControlError.refuse("identity-unavailable") }
        return identity
    }
    /// The public picker and an observation share one verified identity per process.
    /// For an application grant, other processes are never candidates. Do not inspect them.
    @MainActor static func entries(limit: Int = 100, only pid: Int32? = nil) -> [(name: String, app: ScopeApplicationIdentity)] {
        let maxCount = max(0, min(100, limit))
        let running: [NSRunningApplication]
        if let pid {
            guard let app = NSRunningApplication(processIdentifier: pid) else { return [] }
            running = [app]
        } else { running = NSWorkspace.shared.runningApplications }
        var result: [(String, ScopeApplicationIdentity)] = []
        for app in running where result.count < maxCount {
            guard let identity = try? identity(pid: app.processIdentifier) else { continue }
            result.append((String((app.localizedName ?? identity.bundleId).prefix(100)), identity))
        }
        return result
    }
    @MainActor public static func list(limit: Int = 100) -> [[String: Any]] {
        entries(limit: limit).map { name, identity in
            ["name": name, "application": ["bundleId": identity.bundleId, "teamId": identity.teamId,
              "codeHash": identity.codeHash, "pid": identity.pid, "processStart": identity.processStart] as [String: Any]]
        }
    }
}
