import Foundation
import Security

/// The one place Control names a keychain class or the data-protection keychain (tests/computer-use-control-bundle.test.ts).
/// Every item names its access group: Control's own for all of Control's items, the shared community group only for the
/// anchor record. A query without a group matches any entitled group and an add without one goes to the first, so once a
/// runtime build is entitled to two groups an unnamed query could read an item another component planted in the shared
/// group. `ownGroup` is the single group a sealed Control is entitled to today, which the default already meant.
public enum ControlKeychainQuery {
    public static let ownGroup = "DA8QKAQ2C9.com.intenet.agentstozbycs.control"
    public static let sharedGroup = "DA8QKAQ2C9.com.intenet.agentstozbycs.community"
    public enum Group: Sendable { case own, shared }

    public static let approvalKeyTag = Data("com.intenet.agentstozbycs.control.approval-key.v1".utf8)
    public static let standingKeyTag = Data("com.intenet.agentstozbycs.control.standing-key.v1".utf8)
    public static let communityCandidateTag = Data("com.intenet.agentstozbycs.control.community-candidate.v1".utf8)
    public static let bindingService = "com.intenet.agentstozbycs.control.community-binding.v1"
    public static let receivePolicyService = "com.intenet.agentstozbycs.control.community-receive-policy.v1"
    public static let anchorPinService = "com.intenet.agentstozbycs.control.community-anchor-pin.v1"
    public static let anchorProposalsService = "com.intenet.agentstozbycs.control.community-anchor-proposals.v1"
    /// The person's 「중단」 of the standing allowance (StandingPause): its end time, in Control's own group so no other
    /// process can shorten it. Deleted when the person presses 「다시 맡기기」 or turns the allowance off.
    public static let standingPauseService = "com.intenet.agentstozbycs.control.standing-pause.v1"
    /// Shared with Screen and the Viewer, which only read it. Control writes it and code never deletes it.
    public static let anchorRecordService = "com.intenet.agentstozbycs.community-anchor.v1"

    public static var binding: [String: Any] { genericPassword(service: bindingService, account: "binding") }
    public static var receivePolicy: [String: Any] { genericPassword(service: receivePolicyService, account: "policy") }
    public static var receiveReady: [String: Any] { genericPassword(service: receivePolicyService, account: "ready") }
    public static var anchorPin: [String: Any] { genericPassword(service: anchorPinService, account: "pin") }
    public static var anchorProposals: [String: Any] { genericPassword(service: anchorProposalsService, account: "recent") }
    public static var standingPause: [String: Any] { genericPassword(service: standingPauseService, account: "pause") }
    public static var anchorRecord: [String: Any] { genericPassword(service: anchorRecordService, account: "anchor", group: .shared) }

    public static func genericPassword(service: String, account: String, group: Group = .own) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecUseDataProtectionKeychain as String: true,
         kSecAttrService as String: service, kSecAttrAccount as String: account,
         kSecAttrAccessGroup as String: group == .own ? ownGroup : sharedGroup]
    }
    /// A new permanent Secure Enclave P-256 key in Control's group; `label` records what a standing key was made for.
    public static func keyAttributes(tag: Data, label: String?, access: SecAccessControl) -> [String: Any] {
        var privateAttributes: [String: Any] = [kSecAttrIsPermanent as String: true, kSecAttrApplicationTag as String: tag,
                                                kSecAttrAccessControl as String: access]
        if let label { privateAttributes[kSecAttrLabel as String] = label }
        return [kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeySizeInBits as String: 256,
                kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave, kSecUseDataProtectionKeychain as String: true,
                kSecAttrAccessGroup as String: ownGroup, kSecPrivateKeyAttrs as String: privateAttributes]
    }
    public static func keyQuery(tag: Data) -> [String: Any] {
        [kSecClass as String: kSecClassKey, kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
         kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave, kSecAttrApplicationTag as String: tag,
         kSecUseDataProtectionKeychain as String: true, kSecAttrAccessGroup as String: ownGroup]
    }
    public static func deleteKeyQuery(tag: Data) -> [String: Any] {
        [kSecClass as String: kSecClassKey, kSecAttrApplicationTag as String: tag, kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
         kSecUseDataProtectionKeychain as String: true, kSecAttrAccessGroup as String: ownGroup]
    }
}

/// The four keychain calls on a query, so the core checks can run Control's item paths against an in-memory model with
/// data-protection group semantics instead of the person's keychain.
public protocol ControlKeychainItems: Sendable {
    func copyMatching(_ query: [String: Any]) -> (status: OSStatus, value: CFTypeRef?)
    func add(_ attributes: [String: Any]) -> OSStatus
    func update(_ query: [String: Any], _ changes: [String: Any]) -> OSStatus
    func delete(_ query: [String: Any]) -> OSStatus
}

public struct SystemControlKeychainItems: ControlKeychainItems {
    public init() {}
    public func copyMatching(_ query: [String: Any]) -> (status: OSStatus, value: CFTypeRef?) {
        var value: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &value)
        return (status, value)
    }
    public func add(_ attributes: [String: Any]) -> OSStatus { SecItemAdd(attributes as CFDictionary, nil) }
    public func update(_ query: [String: Any], _ changes: [String: Any]) -> OSStatus { SecItemUpdate(query as CFDictionary, changes as CFDictionary) }
    public func delete(_ query: [String: Any]) -> OSStatus { SecItemDelete(query as CFDictionary) }
}
