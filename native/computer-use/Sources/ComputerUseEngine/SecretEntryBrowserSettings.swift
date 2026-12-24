import ComputerUseControlCore
import CoreFoundation
import Foundation

/// A browser's own setting that lets Apple Events (osascript) run JavaScript in its pages: an AI that can run programs on
/// this Mac could then read the field the person's value goes into (SecretEntryInstrumentation). Read-only: this file opens
/// the browser's settings to read them and never writes, creates or moves anything; no value of the person ever reaches it.
/// Only a stored true refuses; a missing, unreadable or unparsable setting does not.
enum SecretEntryBrowserSettings {
    /// The longest Preferences file read (a profile's is a few MB).
    static let preferencesBytes = 64 << 20
    /// The most profile folders read.
    static let profiles = 64

    static func appleEventsJavaScript(bundleId: String, arguments: [String]) -> Bool {
        if SecretEntryInstrumentation.isSafari(bundleId: bundleId) {
            // Settings > Developer > Allow JavaScript from Apple Events, through the preferences daemon.
            return SecretEntryInstrumentation.safariDomains.contains { domain in
                let value = CFPreferencesCopyAppValue(SecretEntryInstrumentation.safariAppleEventsKey as CFString, domain as CFString)
                return (value as? Bool) == true
            }
        }
        guard let relative = SecretEntryInstrumentation.chromiumDataDirectory(bundleId: bundleId) else { return false }
        let directory: URL
        if let custom = SecretEntryInstrumentation.userDataDirectory(arguments: arguments) {
            directory = URL(fileURLWithPath: (custom as NSString).expandingTildeInPath, isDirectory: true)
        } else {
            guard let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return false }
            directory = support.appendingPathComponent(relative, isDirectory: true)
        }
        guard let names = try? FileManager.default.contentsOfDirectory(atPath: directory.path) else { return false }
        for name in names.filter(SecretEntryInstrumentation.isProfileDirectory).sorted().prefix(profiles) {
            let file = directory.appendingPathComponent(name, isDirectory: true).appendingPathComponent("Preferences")
            guard let size = (try? FileManager.default.attributesOfItem(atPath: file.path))?[.size] as? NSNumber,
                  size.intValue > 0, size.intValue <= preferencesBytes,
                  let data = try? Data(contentsOf: file, options: .mappedIfSafe),
                  let preferences = try? JSONSerialization.jsonObject(with: data) else { continue }
            if SecretEntryInstrumentation.allowsAppleEventJavaScript(preferences: preferences) { return true }
        }
        return false
    }
}
