import CryptoKit
import Foundation

/// A link the person tapped inside the portal page that leaves the workspace. The web view never loads it;
/// the app hands it to the system browser. Before this, popups returned nil and every other navigation was
/// cancelled, so bookmarks, deploy/GitHub links and the voice key pages did nothing in the app.
///
/// - `request`: only what WebKit's popup gate lets through leaves (see `Request`). Every portal link that leaves is a
///   `target=_blank` link or a `window.open`, so a main-frame link to another site is cancelled, as before.
/// - `sealed`: the same-network page. Anything on that network could have served it, so it opens nothing.
public enum WorkroomExternalLink {
    public static let maxLength = 8192

    /// How the page asked to leave.
    public enum Request: Sendable, Equatable {
        /// `createWebViewWith` (`window.open`). The app sets `javaScriptCanOpenWindowsAutomatically = false`, so WebKit
        /// asks only on a user gesture.
        case popup
        /// `decidePolicyFor`. `newWindow`: the navigation has no target frame (a `target=_blank` link); WebKit's popup gate
        /// covers it — a scripted click on such a link reaches neither delegate (macOS WebKit probe, 2026-10-16).
        /// A main-frame link is `.linkActivated` even for a scripted `a.click()` with no gesture (same probe), so
        /// `linkActivated` alone is not a tap.
        case navigation(linkActivated: Bool, newWindow: Bool)

        var mayLeave: Bool {
            switch self {
            case .popup: true
            case .navigation(let linkActivated, let newWindow): linkActivated && newWindow
            }
        }
    }

    public static func target(_ url: URL, origin: String, request: Request, sealed: Bool) -> URL? {
        guard request.mayLeave, !sealed, url.absoluteString.utf8.count <= maxLength,
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let scheme = parts.scheme?.lowercased(), scheme == "https" || scheme == "http",
              parts.user == nil, parts.password == nil, let host = parts.host, !host.isEmpty,
              !WorkroomAddress.allowsResponse(url, origin: origin) else { return nil }
        return url
    }
}

/// Where the app keeps the saved workspaces (UserDefaults in the app; a dictionary in tests).
public protocol WorkroomPreferenceStore: AnyObject {
    func string(forKey key: String) -> String?
    func data(forKey key: String) -> Data?
    func set(_ value: Any?, forKey key: String)
    func removeObject(forKey key: String)
}

extension UserDefaults: WorkroomPreferenceStore {}

public enum SavedWorkspace: Sendable, Equatable {
    /// The portal bundled in the app, for the Supabase project a link or QR named.
    case bundled(BundledPortalConfig)
    /// A personal portal opened on the web.
    case web(origin: String)
    /// A Mac's same-network page.
    case lan(origin: String)

    public var isLAN: Bool { if case .lan = self { true } else { false } }

    public var webDataStoreIdentifier: UUID {
        switch self {
        case .bundled(let config): Self.dataStoreID(config.projectStorageKey)
        case .web(let origin), .lan(let origin): Self.dataStoreID(origin)
        }
    }

    /// Historical hash algorithm. Existing web and LAN identifiers must stay byte-for-byte stable.
    fileprivate static func dataStoreID(_ key: String) -> UUID {
        let bytes = Array(SHA256.hash(data: Data(("agentstoz.workroom.v1" + key).utf8)).prefix(16))
        return UUID(uuid: (bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
                           bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]))
    }

    /// What the first screen and the connection sheet show under its button: the hosts that tell two workspaces apart.
    public var hostLabel: String {
        switch self {
        case .bundled(let config): config.portalHost + " · " + config.supabaseHost
        case .web(let origin): String(origin.dropFirst("https://".count))
        case .lan(let origin): String(origin.dropFirst("http://".count))
        }
    }

    public var openLabel: String {
        switch self {
        case .bundled: "앱 작업 공간 열기"
        case .web: "웹 포털의 저장된 연결 열기"
        case .lan: "같은 네트워크 작업 공간 열기"
        }
    }
}

/// The workspaces this phone can reopen. Bundled and web internet workspaces and, beside them, one
/// same-network workspace — a same-network QR used to replace the internet workspace for good, and off
/// that Wi‑Fi every launch reopened a dead page. A connection is saved only after its page loaded
/// (`commit`), so an unusable scan or a cancelled connection never destroys the previous one.
public struct WorkroomSavedWorkspaces {
    /// Before this build: the one pointer, a web OR LAN origin.
    static let originKey = "agentstoz.workroom.origin"
    static let bundledKey = "agentstoz.workroom.bundled"
    private static let legacyNoticeKey = "agentstoz.workroom.bundled.previousProjectForReconnect"
    static let lanKey = "agentstoz.workroom.lan"
    /// Which of the two was saved last: `internet` or `lan`. Absent → internet first.
    static let lastKey = "agentstoz.workroom.last"
    static let internetKindKey = "agentstoz.workroom.internet-kind"

    private let store: WorkroomPreferenceStore
    public init(store: WorkroomPreferenceStore) { self.store = store }

    public var internet: SavedWorkspace? {
        store.string(forKey: Self.internetKindKey) == "web" ? (web ?? bundled) : (bundled ?? web)
    }

    public var bundled: SavedWorkspace? {
        if let data = store.data(forKey: Self.bundledKey), let saved = try? JSONDecoder().decode(BundledPortalConfig.self, from: data),
           let config = BundledPortalConfig(portalOrigin: saved.portalOrigin, supabaseUrl: saved.supabaseUrl, supabaseAnonKey: saved.supabaseAnonKey) {
            return .bundled(config)
        }
        return nil
    }

    public var web: SavedWorkspace? {
        if let value = store.string(forKey: Self.originKey), Self.isWebOrigin(value) { return .web(origin: value) }
        return nil
    }

    public var lan: SavedWorkspace? {
        for key in [Self.lanKey, Self.originKey] {
            if let value = store.string(forKey: key), LANClient.resumableOrigin(value) { return .lan(origin: value) }
        }
        return nil
    }

    /// The workspace the app reopens by itself: the one saved last.
    public var resumeTarget: SavedWorkspace? {
        store.string(forKey: Self.lastKey) == "lan" ? (lan ?? internet) : (internet ?? lan)
    }

    /// The other saved workspace, offered when this one cannot be used.
    public func alternative(to workspace: SavedWorkspace) -> SavedWorkspace? {
        alternatives(to: workspace).first
    }

    public func alternatives(to workspace: SavedWorkspace) -> [SavedWorkspace] {
        let internetSpaces = store.string(forKey: Self.internetKindKey) == "web" ? [web, bundled] : [bundled, web]
        return (internetSpaces + [lan]).compactMap { $0 }.filter { $0.webDataStoreIdentifier != workspace.webDataStoreIdentifier }
    }

    /// Older builds removed the web pointer when a data link opened the bundled page, but did not
    /// delete its WebKit store. The app may offer this exact portal only after checking that store
    /// already exists. This is a candidate, never proof of a valid sign-in or Mac approval.
    public func legacyWebCandidate(for workspace: SavedWorkspace) -> SavedWorkspace? {
        guard case .bundled(let config) = workspace, web == nil else { return nil }
        return .web(origin: config.portalOrigin)
    }

    /// Snapshot only the last project's identity before the first post-upgrade write. If a different QR
    /// opens first, the original user's notice still follows their project. No QR keys or sessions move.
    private func previousProjectForNotice() -> String {
        if let prior = store.string(forKey: Self.legacyNoticeKey) { return prior }
        var prior = ""
        if case .bundled(let config) = bundled { prior = config.projectStorageKey }
        store.set(prior, forKey: Self.legacyNoticeKey)
        return prior
    }

    /// Only for looking up whether the old store exists. The last configuration cannot prove
    /// which projects wrote the vault on that portal. Never open it, copy it, or assign it.
    public func previousBundledStoreForNotice(opening workspace: SavedWorkspace) -> UUID? {
        guard case .bundled(let config) = workspace, previousProjectForNotice() == config.projectStorageKey else { return nil }
        return SavedWorkspace.dataStoreID("bundled:" + config.portalOrigin)
    }

    @discardableResult public func finishPreviousStoreCheck(for workspace: SavedWorkspace) -> Bool {
        guard case .bundled(let config) = workspace, previousProjectForNotice() == config.projectStorageKey else { return false }
        store.set("", forKey: Self.legacyNoticeKey)
        return true
    }

    public func commit(_ workspace: SavedWorkspace) {
        switch workspace {
        case .bundled(let config):
            guard let data = try? JSONEncoder().encode(config) else { return }
            _ = previousProjectForNotice()
            store.set(data, forKey: Self.bundledKey)
            store.set("bundled", forKey: Self.internetKindKey)
            store.set("internet", forKey: Self.lastKey)
        case .web(let origin):
            if let legacy = store.string(forKey: Self.originKey), LANClient.resumableOrigin(legacy),
               store.string(forKey: Self.lanKey) == nil { store.set(legacy, forKey: Self.lanKey) }
            store.set(origin, forKey: Self.originKey)
            store.set("web", forKey: Self.internetKindKey)
            store.set("internet", forKey: Self.lastKey)
        case .lan(let origin):
            store.set(origin, forKey: Self.lanKey)
            if store.string(forKey: Self.originKey).map(LANClient.resumableOrigin) == true { store.removeObject(forKey: Self.originKey) }
            store.set("lan", forKey: Self.lastKey)
        }
        pruneWorkroomPushBindings()
    }

    /// Forget exactly this workspace; the other one stays.
    public func forget(_ workspace: SavedWorkspace) {
        switch workspace {
        case .bundled(let config):
            finishPreviousStoreCheck(for: workspace)
            if case .bundled(let saved) = bundled, saved.projectStorageKey == config.projectStorageKey {
                store.removeObject(forKey: Self.bundledKey)
            }
        case .web(let origin):
            if case .web(let saved) = web, saved == origin { store.removeObject(forKey: Self.originKey) }
        case .lan(let origin):
            if store.string(forKey: Self.lanKey) == origin { store.removeObject(forKey: Self.lanKey) }
            if store.string(forKey: Self.originKey) == origin { store.removeObject(forKey: Self.originKey) }
        }
        if resumeTarget == nil { store.removeObject(forKey: Self.lastKey) }
        else if workspace.isLAN { store.set("internet", forKey: Self.lastKey) }
        else if lan != nil, internet == nil { store.set("lan", forKey: Self.lastKey) }
        pruneWorkroomPushBindings()
    }

    /// A replaced bundled configuration, or a forgotten or wiped workspace, loses which Macs its page reached.
    private func pruneWorkroomPushBindings() {
        WorkroomPushBindings(store: store).prune(keeping: [bundled, web].compactMap { $0 })
    }

    /// A portal address typed into the first screen opens the web deployment, which has its own store: a person
    /// who connected that portal with a link or QR looked signed out and had to pair every Mac again. A typed
    /// address with no QR payload reuses the bundled configuration already saved for the same portal.
    public func bundledReuse(for address: InternetWorkroomAddress) -> BundledPortalConfig? {
        guard address.bundledPortal == nil, address.url.fragment == nil,
              case .bundled(let config) = bundled, config.portalOrigin == address.origin else { return nil }
        return config
    }

    static func isWebOrigin(_ value: String) -> Bool {
        (try? InternetWorkroomAddress(scanned: value + "/remote/"))?.origin == value
    }
}

/// iOS reclaims the page's WebContent process after an app switch. Reload by itself, at most once a minute,
/// before admitting a failure; a page that keeps dying is reported as such, without network advice.
public enum WorkroomContentRecovery {
    public static let minimumInterval: TimeInterval = 60

    /// `loaded`: the page had loaded, was reloaded once already and died again within the minute. Otherwise it died before
    /// its first load (once), and 「다시 연결」 opens the workspace address without a QR's one-use fragment.
    public static func failureMessage(loaded: Bool) -> String {
        loaded
            ? "작업 공간 화면이 짧은 시간에 반복해서 종료되었습니다(iOS가 앱의 메모리를 정리할 때 생길 수 있습니다). 「다시 연결」을 누르면 같은 연결로 다시 엽니다."
            : "작업 공간 화면이 열리기 전에 종료되었습니다(iOS가 앱의 메모리를 정리할 때 생길 수 있습니다). 「다시 연결」은 이 작업 공간 주소를 다시 엽니다. QR로 처음 연결하던 중이었다면 QR을 다시 스캔하세요."
    }

    /// A sign-in window was open when the page died: the reloaded page no longer waits for its answer.
    public static let signInCancelledMessage = "작업 공간 화면이 다시 열리면서 진행 중이던 로그인을 취소했습니다. 로그인을 다시 시도하세요."

    public static func mayReload(lastReload: Date?, now: Date) -> Bool {
        guard let lastReload else { return true }
        return now.timeIntervalSince(lastReload) >= minimumInterval
    }
}

/// What 「이 앱의 연결 정보 지우기」 actually did, in the sentence shown on the first screen.
public struct WorkroomWipeReport: Sendable, Equatable {
    public enum Local: Sendable, Equatable {
        /// The store is gone.
        case removed
        /// The store's identifier remained, but every record in it was deleted.
        case cleared
        /// The request could not be recorded before erasure.
        case notStarted
        /// Records of the isolated previous generation may remain.
        case failed

        public static func from(removed: Bool, remainingRecords: Int?) -> Local {
            removed ? .removed : remainingRecords == 0 ? .cleared : .failed
        }
    }
    public let local: Local
    /// `true`: every paired Mac answered the revoke. `false`/`nil`: not all did, or the page did not answer in time.
    public let macsConfirmed: Bool?
    public init(local: Local, macsConfirmed: Bool?) { self.local = local; self.macsConfirmed = macsConfirmed }

    public var message: String {
        var lines: [String] = []
        switch local {
        case .notStarted: return "삭제 요청을 저장할 수 없어 기존 연결을 유지했습니다. 기기의 저장 공간을 확인한 뒤 다시 시도하세요."
        case .removed, .cleared: lines.append("이 기기에서 이 작업 공간의 로그인·기기 연결 정보를 지웠습니다.")
        case .failed: lines.append("이 기기에서 이전 연결을 분리했습니다. 저장소 삭제를 아직 확인하지 못했습니다. 앱을 다시 열면 정리를 재시도합니다. 지금 다시 연결해도 새 연결은 유지됩니다.")
        }
        if macsConfirmed != true {
            lines.append("Mac의 연결 해제 응답은 확인하지 못했습니다. 그 Mac의 원격제어 창에서 이 기기를 해제할 수 있습니다.")
        }
        return lines.joined(separator: " ")
    }
}

extension BundledPortalConfig {
    /// What the person can recognise, e.g. `portal.example.com` — never the app's internal page origin.
    public var portalHost: String { String(portalOrigin.dropFirst("https://".count)) }
    public var supabaseHost: String { String(supabaseUrl.dropFirst("https://".count)) }

    static let metaConnectSource = "connect-src 'self' https://*.supabase.co wss://*.supabase.co;"

    /// The bundled `remote/index.html` carries the web deployment's meta CSP, which allows only `*.supabase.co`.
    /// WebKit enforces it together with the served header policy, so a self-hosted project accepted by the link
    /// and QR could not be reached at all. Add this project to the meta policy's `connect-src`, exactly as the
    /// header policy already does; nothing else in the page changes (its inline script hash stays valid).
    public func servedHTML(_ html: String) -> String {
        guard !supabaseHost.hasSuffix(".supabase.co"),
              let meta = html.range(of: "<meta http-equiv=\"Content-Security-Policy\""),
              let end = html[meta.upperBound...].range(of: ">"),
              let source = html[meta.upperBound..<end.lowerBound].range(of: Self.metaConnectSource) else { return html }
        let widened = "connect-src 'self' https://*.supabase.co wss://*.supabase.co \(supabaseUrl) wss://\(supabaseHost);"
        return html.replacingCharacters(in: source, with: widened)
    }
}
