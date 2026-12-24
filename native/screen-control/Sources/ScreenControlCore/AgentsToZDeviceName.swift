import Foundation

/// The name the person gave this Mac in AgentsToZ (portal.json `deviceName`). The Viewer offers it as this Mac's community
/// registration name, so the community list, the phone and every OPS call the Mac the same thing. Before 2026-11-07 an
/// empty name field fell back to the macOS computer name, which nobody had chosen for AgentsToZ («cs-work의 MacBook Pro»
/// three times over on the phone). Presentation only: never an identity, key or grant, and an existing registration keeps
/// its name. Mirrors `validateDeviceName` in src/deviceName.ts; the app's placeholder (`DEFAULT_DEVICE_NAME`) is not a name
/// anyone chose, so it is not offered either, nor is one longer than a registration carries (64 bytes, 21 Hangul).
public enum AgentsToZDeviceName {
    static let maximumLength = 40
    static let maximumFileBytes = 8 * 1024 * 1024
    static let appPlaceholder = "이 Mac의 AgentsToZ"

    public static func parse(_ data: Data) -> String? {
        guard data.count <= maximumFileBytes,
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let raw = root["deviceName"] as? String else { return nil }
        let value = raw.precomposedStringWithCanonicalMapping.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, value != appPlaceholder, value.unicodeScalars.count <= maximumLength,
              !value.unicodeScalars.contains(where: refused), RegistrationInvite.isShowableName(value) else { return nil }
        return value
    }

    /// `~/Library/Application Support/com.portmanager.portmanager/portal.json`, the main app's own file; nil when absent,
    /// unreadable, oversized or without a chosen name.
    public static func current(applicationSupport: URL? = nil) -> String? {
        guard let base = applicationSupport ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
        else { return nil }
        let file = base.appending(path: "com.portmanager.portmanager/portal.json")
        guard let size = (try? FileManager.default.attributesOfItem(atPath: file.path))?[.size] as? NSNumber,
              size.intValue <= maximumFileBytes, let data = try? Data(contentsOf: file) else { return nil }
        return parse(data)
    }

    /// This Mac's name in lists other devices show (QR registration, phone notifications, community identity, Mac pairing):
    /// the AgentsToZ name when the person chose one, else the computer name when it can be shown, else 「Mac」.
    /// Read on each call so a rename in AgentsToZ reaches the next invite or notification without restarting Screen.
    public static func preferred(over computerName: String?, applicationSupport: URL? = nil) -> String {
        if let chosen = current(applicationSupport: applicationSupport) { return chosen }
        guard let computerName, RegistrationInvite.isShowableName(computerName) else { return "Mac" }
        return computerName
    }

    private static func refused(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x00...0x1F, 0x7F...0x9F, 0x2028, 0x2029, 0x200E, 0x200F, 0x061C, 0x202A...0x202E, 0x2066...0x2069: return true
        default: return false
        }
    }
}
