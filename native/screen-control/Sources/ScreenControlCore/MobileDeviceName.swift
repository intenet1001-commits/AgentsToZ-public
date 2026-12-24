import Foundation

/// The name a phone or iPad gives itself in a community registration request, which the management Mac's banner and review
/// show. Since iOS 16 an app reads only 「iPhone」 or 「iPad」 as the device name unless Apple grants the user-assigned-name
/// entitlement, so on 2026-11-08 the iPhone 13 and the iPhone 17 both arrived at 3호 as 「iPhone」 and the person could
/// not tell which request was which. The hardware model tells them apart. Presentation only: the registration code is
/// still what the approver compares, and an existing registration keeps its name.
public enum MobileDeviceName {
    /// - Parameters:
    ///   - assigned: `UIDevice.current.name`. Used as is when iOS gave the person's own name rather than the generic one.
    ///   - generic: `UIDevice.current.model`, such as 「iPhone」.
    ///   - machine: the hardware model identifier, such as 「iPhone14,3」 (`machineIdentifier()`).
    public static func requestName(assigned: String, generic: String, machine: String) -> String {
        let assigned = assigned.trimmingCharacters(in: .whitespacesAndNewlines)
        if !assigned.isEmpty, assigned != generic, RegistrationInvite.isShowableName(assigned) { return assigned }
        if let known = models[machine] { return known }
        let kind = RegistrationInvite.isShowableName(generic) && !generic.isEmpty ? generic : "iPhone·iPad"
        // An unlisted model still differs from its neighbours: 「iPhone · iPhone18,3」, as the direct registration shows iPads.
        if machine.hasPrefix("iPhone") || machine.hasPrefix("iPad") || machine.hasPrefix("iPod"),
           RegistrationInvite.isShowableName("\(kind) · \(machine)") { return "\(kind) · \(machine)" }
        return kind
    }

    /// `uname`'s machine field, such as 「iPhone14,3」; 「arm64」 on a simulator.
    public static func machineIdentifier() -> String {
        var info = utsname()
        uname(&info)
        return withUnsafeBytes(of: &info.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    }

    /// Models this team uses or is likely to, by Apple's identifiers. A model missing here falls back to its identifier.
    static let models: [String: String] = [
        "iPhone13,1": "iPhone 12 mini", "iPhone13,2": "iPhone 12", "iPhone13,3": "iPhone 12 Pro", "iPhone13,4": "iPhone 12 Pro Max",
        "iPhone14,4": "iPhone 13 mini", "iPhone14,5": "iPhone 13", "iPhone14,2": "iPhone 13 Pro", "iPhone14,3": "iPhone 13 Pro Max",
        "iPhone14,6": "iPhone SE (3세대)",
        "iPhone14,7": "iPhone 14", "iPhone14,8": "iPhone 14 Plus", "iPhone15,2": "iPhone 14 Pro", "iPhone15,3": "iPhone 14 Pro Max",
        "iPhone15,4": "iPhone 15", "iPhone15,5": "iPhone 15 Plus", "iPhone16,1": "iPhone 15 Pro", "iPhone16,2": "iPhone 15 Pro Max",
        "iPhone17,3": "iPhone 16", "iPhone17,4": "iPhone 16 Plus", "iPhone17,1": "iPhone 16 Pro", "iPhone17,2": "iPhone 16 Pro Max",
        "iPhone17,5": "iPhone 16e",
        "iPhone18,1": "iPhone 17 Pro", "iPhone18,2": "iPhone 17 Pro Max",
        "iPad13,8": "iPad Pro 12.9 (5세대)", "iPad13,9": "iPad Pro 12.9 (5세대)", "iPad13,10": "iPad Pro 12.9 (5세대)", "iPad13,11": "iPad Pro 12.9 (5세대)",
        "iPad16,1": "iPad mini (A17 Pro)", "iPad16,2": "iPad mini (A17 Pro)",
    ]
}
