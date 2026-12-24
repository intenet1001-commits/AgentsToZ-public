import SwiftUI
import WebKit
import CryptoKit
import AuthenticationServices
import AVFoundation
import LocalAuthentication
import OSLog
import Security
import AgentsToZCore
import ScreenControlCore

/// The page owns transport, credentials and CSP. Native messages cannot send terminal commands.
@MainActor final class LANWorkroomSession: NSObject, ObservableObject, Identifiable, WKNavigationDelegate, WKUIDelegate, ASWebAuthenticationPresentationContextProviding {
    enum EndReason {
        case disconnected, background, failed
        var message: String {
            switch self {
            case .disconnected: "모바일 연결을 해제했습니다. Mac에서 실행 중인 AI는 계속 실행됩니다."
            case .background: "앱으로 돌아오면 같은 연결을 이어 사용합니다. 실행 중인 AI를 자동으로 중지하지 않습니다."
            case .failed: "작업 공간 페이지를 불러오지 못했습니다."
            }
        }
    }
    private static let developerVocWebOrigin: String? = nil

    let id = UUID()
    let origin: String
    private let openedStoreIdentifier: UUID
    @Published private(set) var webView: WKWebView?
    @Published private(set) var ended: EndReason?
    @Published private(set) var loading = true
    @Published private(set) var loadIsSlow = false
    @Published fileprivate var showsProjectReconnectNotice = false
    @Published private(set) var fleetAskRequested = false
    @Published private(set) var remoteWorkRequested = false
    @Published fileprivate var savedWorkspacesRequested = false
    /// The https web portal's 「앱 작업 공간에서 워크룸 열기」 (`ScreenWorkroomAppWorkspace`): the saved app workspace waiting for
    /// the person's 「전환」 in a native alert. Nothing switches without that tap (review 2026-12-17).
    @Published fileprivate var appWorkspaceConfirm: BundledPortalConfig? {
        didSet { if appWorkspaceConfirm == nil { appWorkspaceSource = nil } }
    }
    /// Asked to switch with no app workspace saved on this phone: said, with the way to make one.
    @Published fileprivate var appWorkspaceMissing = false
    /// 「등록된 Mac에서 설정 받기」 (2026-12-17): the registered Mac that sent `appWorkspaceConfirm` (nil: the saved one), the
    /// fetch in flight, and why it gave nothing. The Mac a 「워크룸」 row was tapped on is asked first.
    @Published fileprivate var appWorkspaceSource: String?
    @Published fileprivate var appWorkspaceFetching = false
    @Published fileprivate var appWorkspaceFetchFailure: String?
    private var appWorkspacePreferredMac: String?
    @Published private(set) var screenMacsRequested = false
    @Published private(set) var screenViewerRequest: ScreenViewerHandoff.Request?
    @Published private(set) var disconnectConfirmed: Bool?
    @Published private(set) var failureDetail = ""
    private(set) var hasLoadedDocument = false
    /// Opened with a one-use link (a QR's `#pair=…`, a scanned portal fragment). Until its page loads, a tap never closes it
    /// for another workspace (`WorkroomPushRoute.OpenWorkspace.opensWithOneUseLink`): that would cost a new scan.
    let opensWithOneUseLink: Bool
    /// The plain Workroom notice for a tap this workspace does not open (`.alert("워크룸 알림")`).
    @Published var workroomTapNotice: String?
    /// Why a link the app was opened with (KakaoTalk, Messages, the Camera) cannot be used, while this workspace is up
    /// (`.alert("이 링크는 열 수 없습니다")`). RemoteHomeView's own notice sits on the screen this workspace covers.
    @Published var openedLinkIssue: String?
    /// A tapped Workroom notice handed to this page once, when it asks (`agentstozWorkroomPush`).
    private var workroomPush = WorkroomPushHandoff()
    /// The plain notice of each tap still waiting or in flight, by id: shown if the page never takes it.
    private var workroomPushNotices: [String: String] = [:]
    private var workroomPushTicks: Task<Void, Never>?
    /// Set when this session runs the portal bundled in the app (QR carried the Supabase project).
    @Published fileprivate var communityRegistration: PublicEnrollmentScope?
    private var communityDocument = UUID()

    fileprivate func invalidateCommunityRegistration() {
        communityDocument = UUID()
        communityRegistration = nil
    }

    private func communityPageIsCurrent(_ page: WKWebView, document: UUID) -> Bool {
        PublicEnrollmentScope.available(in: Bundle.main.infoDictionary ?? [:], bundleID: Bundle.main.bundleIdentifier)
            && communityDocument == document && ended == nil && wipeStage == nil && !loading
            && UIApplication.shared.applicationState == .active && webView === page
            && page.url?.scheme == BundledPortalConfig.scheme && page.url?.host == BundledPortalConfig.host
    }

    func liveCommunityScope() async throws -> PublicEnrollmentScope? {
        let document = communityDocument
        guard let bundled, let page = webView, communityPageIsCurrent(page, document: document) else { return nil }
        let reply = try await page.callAsyncJavaScript("return await window.agentstozReadCommunityRegistration()",
            arguments: [:], in: nil, contentWorld: .page)
        guard communityPageIsCurrent(page, document: document), let fields = reply as? [String: String] else { return nil }
        return PublicEnrollmentScope(project: bundled.supabaseUrl, portal: bundled.portalOrigin, fields: fields)
    }

    func bindCommunityDevice(_ scope: PublicEnrollmentScope, fields: [String: String]) async throws -> Bool {
        let document = communityDocument
        guard communityRegistration == scope, let page = webView, communityPageIsCurrent(page, document: document) else { return false }
        let reply = try await page.callAsyncJavaScript("return await window.agentstozBindCommunityRegistration(scope,enrollment)",
            arguments: ["scope": scope.publicFields, "enrollment": fields], in: nil, contentWorld: .page)
        return communityPageIsCurrent(page, document: document) && communityRegistration == scope && reply as? Bool == true
    }

    let bundled: BundledPortalConfig?
    var usesInternet: Bool { bundled != nil || origin.hasPrefix("https://") }
    /// The https portal this connection acts for; for a bundled session, the QR's portal.
    private var portalOrigin: String { bundled?.portalOrigin ?? origin }
    /// What the settings sheet names. The bundled page's own origin (`agentstoz-app://portal`) is internal: show the
    /// portal and the Supabase project, which is what tells two workspaces apart.
    var connectionSummary: [String] {
        // A plain line, not the page's full https:// address (iPhone review, 2026-11-23): the host stays for support.
        guard let bundled else {
            let host = URL(string: origin)?.host ?? origin
            return [(usesInternet ? "인터넷 연결 · " : "같은 네트워크 연결 · ") + host]
        }
        // 「데이터 연결」, not the backend's name (phone wave 2, HT-06): the host still tells two workspaces apart.
        return ["포털: " + bundled.portalHost, "데이터 연결: " + bundled.supabaseHost]
    }
    var connectionGuidance: String {
        usesInternet
            ? "외부 인터넷 연결 · 5G와 다른 Wi-Fi에서도 사용할 수 있습니다. 인터넷 상태와 개인 포털 주소를 확인하세요. 원격 작업에는 등록한 컴퓨터가 켜져 있어야 합니다."
            : "같은 네트워크용 QR로 연결했습니다. 이 주소는 일반적인 5G·외부 Wi-Fi에서 접속할 수 없습니다. 컴퓨터에서 외부 인터넷 연결 QR을 열고 아래 「QR 스캔」을 눌러 주세요."
    }
    var failureMessage: String {
        // A page iOS reclaimed is not a network problem: no portal-address or 5G advice for it.
        [EndReason.failed.message, failureDetail, failureIsContentProcess ? WorkroomContentRecovery.failureMessage(loaded: hasLoadedDocument) : connectionGuidance,
         hasLoadedDocument ? "실행 중이던 작업은 자동으로 중지하거나 다시 실행하지 않습니다. 재연결 후 결과를 확인하세요." : ""].filter { !$0.isEmpty }.joined(separator: "\n\n")
    }
    private var failureIsContentProcess = false
    /// iOS reclaims the page's WebContent process after an app switch; the page reloads by itself, once a minute at most.
    private var lastContentReload: Date?
    private var contentReloadPending = false
    /// Which saved workspace this connection is. Saved only once its page loaded (`didFinish`), so a connection that
    /// never comes up does not replace the one the phone had.
    let workspace: SavedWorkspace
    enum WipeStage {
        case revoking, clearing
        var label: String { self == .revoking ? "연결된 Mac에 연결 해제를 알리는 중…" : "이 기기의 정보를 지우는 중…" }
    }
    /// Shown in the settings sheet while 「이 앱의 연결 정보 지우기」 runs (it can take ~10 s on a slow relay).
    @Published private(set) var wipeStage: WipeStage?
    /// What the wipe actually did; the first screen shows its sentence.
    private(set) var wipeReport: WorkroomWipeReport?
    private var lastExternalOpen: (url: URL, at: Date)?
    private func fail(_ detail: String) {
        guard ended == nil else { return }
        failureDetail = detail
        end(.failed)
    }
    private func failNavigation(_ error: Error) {
        let value = error as NSError
        guard value.domain != NSURLErrorDomain || value.code != NSURLErrorCancelled else { return }
        // Never display NSError descriptions/userInfo: they can include the QR fragment.
        let label: String
        switch value.domain == NSURLErrorDomain ? value.code : 0 {
        case NSURLErrorTimedOut: label = "페이지 응답 시간이 초과되었습니다."
        case NSURLErrorNotConnectedToInternet: label = "인터넷에 연결되어 있지 않습니다."
        case NSURLErrorCannotFindHost, NSURLErrorDNSLookupFailed: label = "연결 주소를 찾지 못했습니다."
        case NSURLErrorCannotConnectToHost: label = "연결 대상에 접속하지 못했습니다."
        case NSURLErrorSecureConnectionFailed, NSURLErrorServerCertificateUntrusted: label = "보안 연결을 확인하지 못했습니다."
        default: label = "페이지 연결이 중단되었습니다."
        }
        fail(label + " (코드 \(value.code))")
    }
    private var initialURL: URL?
    private var documentNavigation: WKNavigation?
    private weak var replacedNavigation: WKNavigation?
    private var slowLoadTask: Task<Void, Never>?
    private static let slowLoadDelay: Duration = .seconds(18)
    struct JavaScriptDialog: Identifiable {
        enum Kind { case alert, confirm, prompt }
        let id = UUID()
        let kind: Kind
        let message: String
    }
    private(set) var activeJavaScriptDialog: JavaScriptDialog?
    private var dialogController: UIAlertController?
    private var dialogCompletion: ((String?) -> Void)?
    var isJavaScriptDialogPresented: Bool {
        dialogController?.viewIfLoaded?.window != nil && dialogController?.isBeingPresented == false
    }
    @Published var authenticationIssue: String?
    private var authenticationSession: ASWebAuthenticationSession?
    private var authenticationAttempt: NativeOAuthAttempt?
    private var authenticationTimeout: Task<Void, Never>?
    /// Photos the share extension filed. Handed to the portal's VOC composer one at a time.
    private let vocOutbox = VocShareOutbox.shared()
    /// Set when the current document's composer said `ready`; a new document must say it again.
    private var vocShareReady = false
    /// The item handed to the page and not yet acknowledged.
    private var vocShareInFlight: String?
    private var vocShareTimeout: Task<Void, Never>?
    /// After an unacknowledged hand-off, wait for the next foreground instead of retrying in a loop.
    private var vocShareWaitsForForeground = false
    private var vocShareLoading = false
    /// Items this document was given. A late ack (after the 30 s wait) still counts, so the
    /// same photos are not handed over twice.
    private var vocShareDelivered: Set<String> = []
    static let vocShareAckTimeout: Duration = .seconds(30)

    /// The internet workspace (bundled or web) and, beside it, a same-network one. See `WorkroomSavedWorkspaces`.
    static var savedWorkspaces: WorkroomSavedWorkspaces { WorkroomSavedWorkspaces(store: UserDefaults.standard) }

    convenience init(pairing: LANPairing) {
        let address = WorkroomAddress(pairing: pairing)
        self.init(origin: address.origin, bootstrapURL: address.bootstrapURL)
    }

    /// A typed portal address reuses the bundled sign-in a link or QR already set up for that portal; otherwise the
    /// person looked signed out and had to pair every Mac again (`WorkroomSavedWorkspaces.bundledReuse`).
    convenience init(internet address: InternetWorkroomAddress) {
        if let config = address.bundledPortal ?? Self.savedWorkspaces.bundledReuse(for: address), PortalSchemeHandler.isAvailable,
           let page = config.pageURL(fragment: address.url.fragment) {
            self.init(origin: BundledPortalConfig.pageOrigin, bootstrapURL: page, bundled: config)
        } else {
            self.init(origin: address.origin, bootstrapURL: address.url)
        }
    }

    /// Step ① of onboarding: a 「폰 연결 링크」 opens the bundled portal for its Supabase project with
    /// no pairing at all — sign-in and synced data only. Control still needs a Mac QR + SAS approval.
    /// Same store key as a QR for the same portal, so a later QR reuses this sign-in.
    convenience init?(linked link: PhoneConnectLink) {
        guard PortalSchemeHandler.isAvailable, let config = link.bundledPortal, let page = config.pageURL(fragment: nil) else { return nil }
        self.init(origin: BundledPortalConfig.pageOrigin, bootstrapURL: page, bundled: config)
    }

    /// The bundled portal configuration this phone last used (from a link or a QR), if any.
    static var savedBundledConfig: BundledPortalConfig? {
        if case .bundled(let config) = savedWorkspaces.bundled { config } else { nil }
    }

    static func currentPublicWorkroomPushScope(for workspace: SavedWorkspace) -> WorkroomPushWorkspaceScope? {
        WorkroomPushWorkspaceScope(workspace: workspace,
            storeIdentifier: WorkroomStoreWipe.currentIdentifier(for: workspace.webDataStoreIdentifier))
    }

    var publicWorkroomPushScope: WorkroomPushWorkspaceScope? {
        guard ended == nil, wipeStage == nil,
              let opened = WorkroomPushWorkspaceScope(workspace: workspace, storeIdentifier: openedStoreIdentifier),
              opened == Self.currentPublicWorkroomPushScope(for: workspace) else { return nil }
        return opened
    }

    /// Discover only whether the old web store exists. Never read/copy its credentials, create
    /// a store while probing, or revive one explicitly scheduled for deletion.
    static func alternativeWorkspaces(to workspace: SavedWorkspace) async -> [SavedWorkspace] {
        let saved = savedWorkspaces
        var choices = saved.alternatives(to: workspace)
        if let candidate = saved.legacyWebCandidate(for: workspace) {
            let identifier = WorkroomStoreWipe.currentIdentifier(for: candidate.webDataStoreIdentifier)
            if !WorkroomStoreWipe.isPending(identifier), await WKWebsiteDataStore.allDataStoreIdentifiers.contains(identifier) {
                choices.append(candidate)
            }
        }
        return choices
    }

    /// Reopen the workspace this phone saved last.
    static func resumeSaved() -> LANWorkroomSession? {
        savedWorkspaces.resumeTarget.flatMap(open)
    }

    static func open(_ workspace: SavedWorkspace) -> LANWorkroomSession? {
        switch workspace {
        case .bundled(let config):
            guard PortalSchemeHandler.isAvailable, let page = config.pageURL(fragment: nil) else { return nil }
            return LANWorkroomSession(origin: BundledPortalConfig.pageOrigin, bootstrapURL: page, bundled: config)
        case .web(let origin), .lan(let origin):
            return LANWorkroomSession(resuming: origin)
        }
    }

    private static func supportedOrigin(_ value: String) -> Bool {
        LANClient.resumableOrigin(value) || (try? InternetWorkroomAddress(scanned: value + "/remote/"))?.origin == value
    }

    convenience init?(resuming origin: String) {
        guard Self.supportedOrigin(origin), let url = URL(string: origin + "/remote/") else { return nil }
        self.init(origin: origin, bootstrapURL: url)
    }

    private init(origin: String, bootstrapURL: URL, bundled: BundledPortalConfig? = nil) {
        self.origin = origin
        self.bundled = bundled
        opensWithOneUseLink = !(bootstrapURL.fragment ?? "").isEmpty
        workspace = bundled.map { .bundled($0) } ?? (origin.hasPrefix("https://") ? .web(origin: origin) : .lan(origin: origin))
        let identifier = workspace.webDataStoreIdentifier
        openedStoreIdentifier = WorkroomStoreWipe.currentIdentifier(for: identifier)
        super.init()
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = WorkroomStoreWipe.openStore(identifier)
        if let legacy = Self.savedWorkspaces.previousBundledStoreForNotice(opening: workspace) {
            Task { [weak self] in
                let exists = await WorkroomStoreWipe.hasPreviousStore(legacy, for: identifier)
                guard let self, self.ended == nil, self.wipeStage == nil,
                      Self.savedWorkspaces.finishPreviousStoreCheck(for: self.workspace) else { return }
                self.showsProjectReconnectNotice = exists
            }
        }
        if let bundled, let handler = PortalSchemeHandler(config: bundled),
           let data = try? JSONSerialization.data(withJSONObject: ["portalOrigin": bundled.portalOrigin, "supabaseUrl": bundled.supabaseUrl, "supabaseAnonKey": bundled.supabaseAnonKey]),
           let json = String(data: data, encoding: .utf8) {
            configuration.setURLSchemeHandler(handler, forURLScheme: BundledPortalConfig.scheme)
            // Native user script: not subject to the page CSP, and read-only for the page.
            configuration.userContentController.addUserScript(WKUserScript(
                source: "Object.defineProperty(window,'agentstozBundledPortal',{value:Object.freeze(" + json + "),writable:false});",
                injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        if !usesInternet {
            let world = WKContentWorld.world(name: "AgentsToZLANWorkspace")
            configuration.userContentController.add(
                WorkroomLANConnectedHandler(owner: self), contentWorld: world, name: "agentstozLANConnected")
            // Released LAN pages switch this chip to online only after the Mac proved the session.
            // Observe it in an isolated world so older Macs need no new endpoint or bridge call.
            configuration.userContentController.addUserScript(WKUserScript(source: """
                (() => {
                    const connection = document.getElementById('connection');
                    if (!connection) return;
                    const report = () => {
                        if (!connection.matches('.status.online')) return;
                        observer.disconnect();
                        window.webkit.messageHandlers.agentstozLANConnected.postMessage('connected');
                    };
                    const observer = new MutationObserver(report);
                    observer.observe(connection, { attributes: true, attributeFilter: ['class'] });
                    report();
                })();
                """, injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: world))
            // After the page's own 「연결 해제」 nothing on it works any more; its 「QR로 다시 연결」 and 「처음 화면으로」 come here,
            // in the same isolated world (device lane 2026-12-21: a dead end with every control still enabled). The page shows
            // them only when this flag is set, so an older app never gets buttons that do nothing; it only ever sends these
            // two fixed words, and only for a page that marked its session ended.
            configuration.userContentController.addUserScript(WKUserScript(source: Self.lanPageExitScript,
                injectionTime: .atDocumentStart, forMainFrameOnly: true, in: world))
        }
        // The native picker, Mac list and Viewer: the bundled portal and the https portal a phone paired through before
        // the portal was bundled. A phone that kept that web workspace had no bridge at all, so 「Mac 화면으로 열기」 did
        // nothing on a current build (iPhone 17 Pro, TestFlight 3039, 2026-11-23). LAN pages never get them.
        if bundled != nil {
            if PublicEnrollmentScope.available(in: Bundle.main.infoDictionary ?? [:], bundleID: Bundle.main.bundleIdentifier) {
                configuration.userContentController.addScriptMessageHandler(WorkroomCommunityEnrollmentHandler(owner: self),
                    contentWorld: .page, name: "agentstozCommunityEnrollment")
            }
            configuration.userContentController.addScriptMessageHandler(WorkroomSavedWorkspacesHandler(owner: self), contentWorld: .page, name: "agentstozSavedWorkspaces")
            configuration.userContentController.addUserScript(WKUserScript(
                source: "Object.defineProperty(window,'agentstozWorkroomRegistrationSummary',{value:true,writable:false});",
                injectionTime: .atDocumentStart, forMainFrameOnly: true
            ))
            // The Screen-registered Workroom (design §4.5): the bundled page only, never the https portal or a LAN page.
            configuration.userContentController.addScriptMessageHandler(WorkroomScreenWorkroomHandler(owner: self), contentWorld: .page, name: ScreenWorkroomBridge.name)
            configuration.userContentController.addScriptMessageHandler(WorkroomPeerApprovalHandler(owner: self), contentWorld: .page, name: "agentstozWorkroomPeerApproval")
            configuration.userContentController.addUserScript(WKUserScript(
                source: ScreenWorkroomBridge.flagScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        // The https web portal has no Screen Workroom bridge; a phone with a direct Screen registration is told so (one
        // boolean) and can switch to the app workspace on a tap (iPhone 17 Pro, TestFlight 4583, 2026-12-17).
        if ScreenWorkroomAppWorkspace.installs(bundled: bundled != nil, origin: origin) {
            configuration.userContentController.addScriptMessageHandler(WorkroomScreenAppWorkspaceHandler(owner: self), contentWorld: .page,
                                                                       name: ScreenWorkroomAppWorkspace.name)
            configuration.userContentController.addUserScript(WKUserScript(
                source: ScreenWorkroomAppWorkspace.flagScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        if Self.presentsNativePickers(origin: origin, bundled: bundled != nil) {
            for name in Self.presentationBridgeNames {
                configuration.userContentController.add(WorkroomCommunityPresentationHandler(owner: self), name: name)
            }
            configuration.userContentController.addScriptMessageHandler(WorkroomLivePushHandler(owner: self), contentWorld: .page, name: "agentstozLivePush")
            // A tapped Workroom notice, handed over once when the page asks; the page opens that session itself, only on the Mac
            // the notice came from. Not a presentation bridge: it answers.
            configuration.userContentController.addScriptMessageHandler(WorkroomPushTapHandler(owner: self), contentWorld: .page, name: "agentstozWorkroomPush")
        }
        // WKWebView otherwise treats duplex Realtime audio like ordinary media.
        // Explicit inline/autoplay support plus a voice-chat audio route prevents
        // the microphone track from ending as soon as remote audio is attached.
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.userContentController.addUserScript(WKUserScript(
            source: "Object.defineProperty(window,'agentstozNativeWorkroom',{value:true,writable:false});",
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        ))
        if origin.hasPrefix("https://") || bundled != nil {
            configuration.userContentController.add(WorkroomOAuthHandler(owner: self), name: "agentstozOAuth")
            configuration.userContentController.addUserScript(WKUserScript(source: "Object.defineProperty(window,'agentstozNativeOAuth',{value:true,writable:false});", injectionTime: .atDocumentStart, forMainFrameOnly: true))
            // Photos shared from the Photos app reach the portal's VOC composer only through
            // this portal page; LAN pages never get the flag or the handler.
            configuration.userContentController.add(WorkroomVocShareHandler(owner: self), name: "agentstozVocShare")
            configuration.userContentController.addUserScript(WKUserScript(source: "Object.defineProperty(window,'agentstozNativeVocShare',{value:true,writable:false});", injectionTime: .atDocumentStart, forMainFrameOnly: true))
            // 「개발자에게 로그 보내기」: the portal page (never a LAN page) may ask for this app's own recent log lines.
            configuration.userContentController.addScriptMessageHandler(WorkroomDiagnosticLogsHandler(), contentWorld: .page, name: "agentstozDiagnosticLogs")
            configuration.userContentController.addUserScript(WKUserScript(source: "Object.defineProperty(window,'agentstozNativeDiagnosticLogs',{value:true,writable:false});", injectionTime: .atDocumentStart, forMainFrameOnly: true))
            // Give the official web workspace the public receiver pinned in the signed iPhone bundle.
            // A personal portal, LAN page, subframe or navigation to another origin gets no endpoint.
            if let developerVocOrigin = Self.developerVocWebOrigin,
               origin == developerVocOrigin,
               let endpoint = PortalSchemeHandler.developerVocEndpoint,
               let encodedOrigin = try? JSONEncoder().encode(developerVocOrigin),
               let originJSON = String(data: encodedOrigin, encoding: .utf8),
               let encodedEndpoint = try? JSONEncoder().encode(endpoint),
               let endpointJSON = String(data: encodedEndpoint, encoding: .utf8) {
                configuration.userContentController.addUserScript(WKUserScript(
                    source: "if(location.origin===" + originJSON + ")Object.defineProperty(window,'agentstozNativeDeveloperVocEndpoint',{value:" + endpointJSON + ",writable:false});",
                    injectionTime: .atDocumentStart, forMainFrameOnly: true))
            }
            // Tells the portal that a tapped external link opens (in the system browser), so a bookmark counts a
            // visit only when something can open it. LAN pages stay sealed and never get it.
            configuration.userContentController.addUserScript(WKUserScript(source: "Object.defineProperty(window,'agentstozNativeExternalLinks',{value:true,writable:false});", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        // Popups reach `createWebViewWith` only from a tap; that is what makes it a user-activated external link.
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        let web = WKWebView(frame: .zero, configuration: configuration)
        // Real-device-only page bugs (a blank workroom terminal, 2026-10-02) need Safari Web Inspector.
        // Only the development/TestFlight channels, and only over a trusted cable; App Store builds stay closed.
        let channel = Bundle.main.object(forInfoDictionaryKey: "AgentsToZReleaseChannel") as? String
        web.isInspectable = WorkroomInspectionPolicy.permits(releaseChannel: channel)
        web.allowsBackForwardNavigationGestures = false
        web.navigationDelegate = self
        web.uiDelegate = self
        webView = web
        // LAN needs a verified session. An internet portal can be saved once its page loads.
        loadPage(bootstrapURL, in: web, allowsBootstrap: true)
    }

    /// Ending on purpose must take the stored session with it, or "연결 해제" would leave a token
    /// on this phone that the next connection silently resumes. Same-network workroom only (the native LAN list);
    /// its saved pointer goes too, so a relaunch does not reopen what was just ended.
    static func forget(origin: String) async {
        let workspace = SavedWorkspace.lan(origin: origin)
        let logical = workspace.webDataStoreIdentifier
        let retired = WorkroomStoreWipe.currentIdentifier(for: logical)
        guard WorkroomStoreWipe.retire(retired, for: logical) else { return }
        savedWorkspaces.forget(workspace)
        await WorkroomStoreWipe.startRemoval(retired).wait()
    }

    func selectTab(_ value: String) {
        guard ["home", "projects", "workroom", "bookmarks", "records"].contains(value) else { return }
        // Fixed UI action only; no native command/path/token bridge.
        webView?.evaluateJavaScript("document.querySelector('button[data-workspace-tab=\"" + value + "\"]')?.click()", completionHandler: nil)
    }

    /// The page gets this long to tell its Macs; a stalled relay must not hold the settings sheet.
    static let pageDisconnectTimeout: Duration = .seconds(10)
    /// The page waits up to 20 s for its Macs (SCREEN_APP_WORKSPACE_PAGE_TIMEOUT_MS); a little more here.
    static let appWorkspacePageTimeout: Duration = .seconds(25)

    /// 「이 앱의 연결 정보 지우기」: tell every paired Mac (the page does it, bounded), then delete this workspace's
    /// store for real and keep what actually happened in `wipeReport`.
    func disconnect() async {
        guard wipeStage == nil else { return }
        // Record the decision before any suspension. A reconnect can already use its new store.
        let identifier = workspace.webDataStoreIdentifier
        if WorkroomStoreWipe.retire(openedStoreIdentifier, for: identifier) {
            if let bundled { PublicWorkroomPushPins.forget(bundled) }
            Self.savedWorkspaces.forget(workspace)
        } else if WorkroomStoreWipe.currentIdentifier(for: identifier) == openedStoreIdentifier {
            wipeReport = WorkroomWipeReport(local: .notStarted, macsConfirmed: nil)
            return
        }
        wipeStage = .revoking
        workroomPush.end()
        settleWorkroomPushTicks()
        let acknowledgement = await askPageToDisconnect()
        disconnectConfirmed = acknowledgement == true
        wipeStage = .clearing
        let job = endAndStartStoreRemoval()
        await job.wait()
        let local = WorkroomWipeReport.Local.from(removed: job.removed, remainingRecords: job.remainingRecords)
        wipeReport = WorkroomWipeReport(local: local, macsConfirmed: acknowledgement)
        wipeStage = nil
    }

    /// The host page owns the session and performs its own narrow protocol revocation (every paired Mac in the
    /// portal). `nil`: no page, an error, or no answer within `pageDisconnectTimeout`.
    private func askPageToDisconnect() async -> Bool? {
        guard let web = webView else { return nil }
        let answer = PageAnswer()
        return await withCheckedContinuation { (continuation: CheckedContinuation<Bool?, Never>) in
            answer.continuation = continuation
            // A stalled JavaScript promise must not keep a strong Swift reference to this WebView.
            web.callAsyncJavaScript(
                "if (typeof window.agentstozDisconnect === 'function') return await window.agentstozDisconnect(); document.querySelector('[data-workspace-disconnect]')?.click(); return false;",
                arguments: [:], in: nil, in: .page
            ) { result in answer.finish((try? result.get()) as? Bool) }
            Task { @MainActor in
                try? await Task.sleep(for: Self.pageDisconnectTimeout)
                answer.finish(nil)
            }
        }
    }

    private func endAndStartStoreRemoval() -> WorkroomStoreWipe.Removal {
        let store = webView?.configuration.websiteDataStore
        end(.disconnected)
        return WorkroomStoreWipe.startRemoval(openedStoreIdentifier) {
            guard let store else { return nil }
            return await WorkroomStoreWipe.clearLive(store)
        }
    }

    private func loadPage(_ url: URL, in web: WKWebView, allowsBootstrap: Bool = false) {
        clearSlowLoad()
        replacedNavigation = documentNavigation
        documentNavigation = nil
        web.stopLoading()
        loading = true
        initialURL = allowsBootstrap ? url : nil
        guard let navigation = web.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)) else {
            fail("작업 공간 페이지 열기를 시작하지 못했습니다.")
            return
        }
        documentNavigation = navigation
        // A navigation can wait long after the main response. Keep it running while offering recovery.
        slowLoadTask = Task { [weak self] in
            try? await Task.sleep(for: Self.slowLoadDelay)
            guard !Task.isCancelled, let self, self.loading, self.ended == nil else { return }
            self.loadIsSlow = true
        }
    }

    private func clearSlowLoad() {
        slowLoadTask?.cancel()
        slowLoadTask = nil
        if loadIsSlow { loadIsSlow = false }
    }

    func retry() {
        guard ended != .disconnected, let web = webView else { return }
        ended = nil; failureDetail = ""; failureIsContentProcess = false; contentReloadPending = false
        loadPage(URL(string: origin + "/remote/")!, in: web)
    }

    /// The app came to the front: a share may be waiting, and a page iOS reclaimed in the background reloads now.
    func foreground() {
        if bundled != nil {
            webView?.evaluateJavaScript("window.dispatchEvent(new Event('agentstoz:native-foreground'))", completionHandler: nil)
        }
        vocShareForeground()
        if contentReloadPending { contentReloadPending = false; reloadAfterContentProcess() }
    }

    private func reloadAfterContentProcess() {
        guard ended == nil, let web = webView else { return }
        loadPage(URL(string: origin + "/remote/")!, in: web)
    }

    func end(_ reason: EndReason) {
        // Keep the single document, selected target and draft across screen lock. WebKit may
        // suspend networking; the host page resumes its own socket without replaying mutations.
        if reason == .background { invalidateCommunityRegistration(); return }
        guard ended == nil || reason == .disconnected else { return }
        clearSlowLoad()
        releaseDocumentBoundState(signInNotice: nil)
        // The workspace closed: a tap waiting for it or in flight goes, silently.
        workroomPush.end()
        settleWorkroomPushTicks()
        if reason == .failed { ended = reason; loading = false; initialURL = nil; return }
        ended = reason; loading = false; initialURL = nil
        let previous = webView
        webView = nil
        previous?.navigationDelegate = nil
        previous?.uiDelegate = nil
        previous?.stopLoading()
        // Destroy the document/WebSocket. Never issue terminal close, input or Ctrl+C.
        previous?.loadHTMLString("", baseURL: nil)
    }

    /// What belongs to the current document: its open dialog, a sign-in waiting to answer it, the VOC hand-off. Released
    /// when the page ends, and when iOS reclaimed its process — the reloaded page is a new document that waits for none
    /// of them (a confirm left on screen answered nothing and blocked the new page's dialogs). `signInNotice`: what to
    /// tell the person when a sign-in was in flight.
    private func releaseDocumentBoundState(signInNotice: String?) {
        invalidateCommunityRegistration()
        screenViewerRequest = nil
        if let dialog = activeJavaScriptDialog { completeJavaScriptDialog(dialog.id, response: nil) }
        resetVocShare()
        // The next document must ask for a tap again; one in flight to this document is not redelivered.
        workroomPush.documentCommitted()
        let signingIn = authenticationAttempt != nil || authenticationSession != nil
        authenticationAttempt = nil; authenticationTimeout?.cancel(); authenticationTimeout = nil; authenticationSession?.cancel(); authenticationSession = nil
        if signingIn, let signInNotice { authenticationIssue = signInNotice }
    }

    fileprivate func receiveOAuth(_ message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, pageOriginMatches(message.frameInfo.securityOrigin),
              let body = message.body as? [String: String], Set(body.keys) == ["authorizeURL", "state"],
              let url = body["authorizeURL"], let state = body["state"] else { return }
        // A bundled portal may use a self-hosted Supabase (the project its link or QR named).
        guard let request = try? NativeOAuthRequest(authorizationURL: url, state: state, projectHost: bundled?.supabaseHost) else {
            // Answer at once rather than leaving the page to wait out its 5-minute timeout.
            guard state.utf8.count <= 128, state.unicodeScalars.allSatisfy({ $0.isASCII && (CharacterSet.alphanumerics.contains($0) || $0 == "-" || $0 == "_") }) else { return }
            authenticationIssue = "이 로그인 요청은 연결된 Supabase 프로젝트의 형식이 아니어서 열지 않았습니다. (request-rejected)"
            publishOAuth(state: state, code: nil); return
        }
        guard authenticationSession == nil, webView?.window != nil else {
            authenticationIssue = "로그인 창을 표시할 준비가 되지 않았습니다. 앱 화면으로 돌아온 뒤 다시 시도하세요."
            publishOAuth(state: state, code: nil); return
        }
        authenticationIssue = nil
        let attempt = NativeOAuthAttempt(); authenticationAttempt = attempt
        let session = ASWebAuthenticationSession(url: request.authorizationURL, callbackURLScheme: NativeOAuthRequest.callbackScheme) { [weak self] callback, error in
            Task { @MainActor in
                guard let self, var current = self.authenticationAttempt, current.consume(id: attempt.id) else { return }
                self.authenticationAttempt = nil; self.authenticationTimeout?.cancel(); self.authenticationTimeout = nil; self.authenticationSession = nil
                let nsError = error as NSError?
                if callback == nil,
                   nsError?.domain == ASWebAuthenticationSessionError.errorDomain,
                   nsError?.code == ASWebAuthenticationSessionError.Code.canceledLogin.rawValue {
                    self.publishOAuth(state: state, code: nil, userCancelled: true)
                    return
                }
                let code = callback.flatMap { try? request.authorizationCode(from: $0) }
                if code == nil {
                    let parts = callback.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) }
                    let category: String
                    if let nsError, nsError.domain == ASWebAuthenticationSessionError.errorDomain {
                        category = "system-" + String(nsError.code)
                    } else if callback != nil {
                        category = "callback-rejected"
                    } else { category = "no-callback" }
                    // One bounded diagnostic, without URLs, codes, state values or NSError userInfo.
                    let fragmentKind = parts?.percentEncodedFragment.map { $0.isEmpty ? "empty" : "nonempty" } ?? "absent"
                    let diagnostic = category + ";fragment=" + fragmentKind
                        + ";code=" + String(parts?.queryItems?.contains(where: { $0.name == "code" }) == true)
                        + ";state=" + String(parts?.queryItems?.contains(where: { $0.name == "state" }) == true)
                        + ";error=" + String(parts?.queryItems?.contains(where: { $0.name == "error" }) == true)
                    UserDefaults.standard.set(diagnostic, forKey: "agentstoz.auth.lastFailure")
                    self.authenticationIssue = callback != nil
                        ? "Google 로그인 후 앱으로 돌아온 응답을 검증하지 못했습니다. Supabase의 앱 복귀 주소와 응답 형식을 확인해야 합니다. (" + diagnostic + ")"
                        : "iPhone 로그인 창에서 완료 응답을 받지 못했습니다. (" + category + ")"
                }
                self.publishOAuth(state: state, code: code)
            }
        }
        session.presentationContextProvider = self
        session.prefersEphemeralWebBrowserSession = false
        authenticationSession = session
        guard session.start() else { authenticationAttempt = nil; authenticationSession = nil; authenticationIssue = "iPhone이 로그인 창을 시작하지 못했습니다. 앱을 앞에 둔 상태에서 다시 시도하세요. (start-failed)"; publishOAuth(state: state, code: nil); return }
        authenticationTimeout = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(NativeOAuthAttempt.timeout)) } catch { return }
            guard let self, self.authenticationAttempt?.id == attempt.id else { return }
            self.authenticationAttempt = nil; self.authenticationTimeout = nil
            let expiredSession = self.authenticationSession; self.authenticationSession = nil
            expiredSession?.cancel()
            self.authenticationIssue = "로그인 대기 시간이 만료되었습니다. 기존 QR 연결 정보는 유지됩니다."
            self.publishOAuth(state: state, code: nil)
        }
    }

    /// The OAuth bridge and camera/microphone are bound to this connection's page origin:
    /// its https portal, or the app's own bundled portal origin.
    fileprivate func pageOriginMatches(_ origin: WKSecurityOrigin) -> Bool {
        if bundled != nil {
            return origin.protocol == BundledPortalConfig.scheme && origin.host == BundledPortalConfig.host
        }
        guard self.origin.hasPrefix("https://"), let expected = URLComponents(string: self.origin) else { return false }
        return origin.protocol == "https" && origin.host == expected.host && [0, expected.port ?? 443].contains(origin.port)
    }

    fileprivate func rememberConnectedLANWorkspace(_ message: WKScriptMessage) {
        guard !usesInternet, ended == nil, wipeStage == nil, let webView, message.webView === webView,
              message.frameInfo.isMainFrame, let body = message.body as? String,
              let expected = URLComponents(string: origin), let host = expected.host else { return }
        let actual = message.frameInfo.securityOrigin
        guard actual.protocol == "http", actual.host == host, actual.port == (expected.port ?? 80) else { return }
        if let exit = LANPageExit(rawValue: body) {
            // The page has already ended its session; the view finishes the job (`disconnect()`) and goes where asked.
            if pageExit == nil { pageExit = exit }
            return
        }
        guard body == "connected" else { return }
        // An HTTP 200 only proves that the page loaded. A rejected or used QR must not be saved.
        if Self.savedWorkspaces.resumeTarget != workspace { Self.savedWorkspaces.commit(workspace) }
    }

    /// Where the same-Wi-Fi page's ended state sends the person: the QR scanner or the app's first screen.
    enum LANPageExit: String { case rescan = "exit:rescan", home = "exit:home" }
    @Published fileprivate(set) var pageExit: LANPageExit?

    /// Isolated world, document start: tells the page the app takes its two ended-state buttons, and posts which one was
    /// tapped while the page says its session ended (`body[data-lan-session="ended"]`, set by its 「연결 해제」).
    static let lanPageExitScript = """
        (() => {
            document.documentElement.dataset.nativeLanExit = '1';
            document.addEventListener('click', event => {
                const target = event.target instanceof Element ? event.target.closest('[data-native-lan-exit]') : null;
                if (!target || !document.body || document.body.dataset.lanSession !== 'ended') return;
                const exit = target.getAttribute('data-native-lan-exit');
                if (exit !== 'rescan' && exit !== 'home') return;
                window.webkit.messageHandlers.agentstozLANConnected.postMessage('exit:' + exit);
            }, true);
        })();
        """

    static let presentationBridgeNames = ["agentstozFleetAsk", "agentstozRemoteWork", "agentstozScreenMacs", "agentstozScreenViewer", "agentstozScreenViewerIntent"]
    /// The bundled portal, or the https portal of a phone that paired through it; never a LAN page.
    static func presentsNativePickers(origin: String, bundled: Bool) -> Bool { bundled || origin.hasPrefix("https://") }

    // The portal can open the native picker; selections, questions and receipts stay in SwiftUI.
    fileprivate func receiveCommunityPresentation(_ message: WKScriptMessage) {
        guard Self.presentsNativePickers(origin: origin, bundled: bundled != nil), ended == nil, let webView, message.webView === webView,
              message.frameInfo.isMainFrame, pageOriginMatches(message.frameInfo.securityOrigin),
              let body = message.body as? String else { return }
        if message.name == "agentstozScreenViewerIntent" {
            screenViewerRequest = ScreenViewerHandoff.Request.applying(body, to: screenViewerRequest)
            return
        }
        if message.name == "agentstozScreenViewer" {
            guard let request = ScreenViewerHandoff.Request(id: UUID(), fingerprint: body, allowsDeferredOpen: false) else { return }
            screenViewerRequest = request
            return
        }
        guard body == "open" else { return }
        switch message.name {
        case "agentstozFleetAsk": fleetAskRequested = true
        case "agentstozRemoteWork": remoteWorkRequested = true
        case "agentstozScreenMacs": screenMacsRequested = true
        default: break
        }
    }

    func clearFleetAskRequest() { fleetAskRequested = false }
    func clearRemoteWorkRequest() { remoteWorkRequested = false }
    func clearScreenMacsRequest() { screenMacsRequested = false }
    func clearScreenViewerRequest(_ id: UUID) {
        if screenViewerRequest?.id == id { screenViewerRequest = nil }
    }

    // MARK: 「워크룸」 on a Mac row → this page opens that Mac's Screen-registered Workroom
    //
    // The page asks native for its Mac list first (`agentstozScreenWorkroom` `list`); only then does it listen. A tap before
    // that waits here and goes once the list was answered. The page opens only a Mac its list named: for one it does not
    // know (registered in 「Mac 화면」 after the page listed) it asks for the list once more, and when that list does not
    // name the Mac either, nothing can open it and this says so (`ScreenWorkroomBridge.RowTaps`).
    private var screenWorkroomTaps = ScreenWorkroomBridge.RowTaps()
    /// A QR row the native list leaves out (its registration lacks what the Workroom signs with, or it is past the list's
    /// limit): the phone knows only that its own list does not name the Mac.
    static let screenWorkroomUnlistedNotice = "이 Mac은 이 기기의 워크룸 목록에 없어 열지 못했습니다. 「Mac 화면」을 닫고 작업 공간의 「워크룸」에서 저장된 연결을 확인하세요."
    /// The page is not up (it failed to load or ended), so nothing can take the tap; the sheet stays and says this.
    static let screenWorkroomPageDownNotice = "작업 공간 화면이 열려 있지 않아 워크룸을 열 수 없습니다. 이 창을 닫고 「다시 연결」을 누른 뒤 다시 여세요."

    /// False when this page cannot take the tap: the caller keeps its screen and says why instead of closing on nothing.
    @discardableResult
    func requestScreenWorkroom(macFp: String) -> Bool {
        guard bundled != nil, ended == nil, ScreenWorkroomBridge.openEventScript(macFp: macFp) != nil else { return false }
        if let step = screenWorkroomTaps.tapped(macFp, now: .now) { runScreenWorkroomSteps([step]) }
        return true
    }

    /// The web portal's way to the Screen Workroom (`ScreenWorkroomAppWorkspace`): ask the person (native alert) to switch to the
    /// app workspace this phone saved, or say there is none. False when this page cannot take it (not the web portal, not loaded,
    /// no direct registration, app not in front).
    @discardableResult
    func requestAppWorkspace() -> Bool {
        guard ScreenWorkroomAppWorkspace.installs(bundled: bundled != nil, origin: origin), ended == nil, !loading,
              UIApplication.shared.applicationState == .active,
              PortalSchemeHandler.isAvailable, ScreenWorkroomConnector.holdsDirectRegistration() else { return false }
        if let config = ScreenWorkroomAppWorkspace.target(saved: Self.savedBundledConfig) { appWorkspaceConfirm = config }
        else { appWorkspaceMissing = true }
        return true
    }

    /// The Mac whose 「워크룸」 row was tapped: asked first if the person then picks 「등록된 Mac에서 설정 받기」. Native only — the
    /// fingerprint never reaches the page.
    fileprivate func preferAppWorkspaceMac(_ macFp: String?) { appWorkspacePreferredMac = macFp }

    /// 「등록된 Mac에서 설정 받기」 in the missing-workspace alert — a person's tap, never the page (the page's `open` only raises
    /// that alert). The registered Mac answers over the Screen-authenticated channel; a found workspace goes to the same
    /// confirmation as a saved one, naming the Mac that sent it. Nothing is saved before 「전환」: the workspace is committed when
    /// its page first loads (`savedWorkspaces.commit`), as for a QR.
    fileprivate func fetchAppWorkspaceFromMac() {
        guard ScreenWorkroomAppWorkspace.installs(bundled: bundled != nil, origin: origin), ended == nil, !appWorkspaceFetching,
              UIApplication.shared.applicationState == .active, PortalSchemeHandler.isAvailable else { return }
        appWorkspaceFetching = true
        let preferred = appWorkspacePreferredMac
        appWorkspacePreferredMac = nil
        Task { @MainActor [weak self] in
            // Same Wi‑Fi first (the Screen-authenticated channel); off it, the web portal carries a Screen-signed statement.
            let outcome = await ScreenWorkroomConnector.shared.appWorkspace(preferring: preferred)
            guard let self else { return }
            if case let .found(config, macName) = outcome {
                self.appWorkspaceFetching = false
                guard self.ended == nil else { return }
                self.appWorkspaceSource = macName
                self.appWorkspaceConfirm = config
                return
            }
            let remote = self.ended == nil ? await self.appWorkspaceThroughPage(preferring: preferred) : .noAnswer
            self.appWorkspaceFetching = false
            guard self.ended == nil else { return }
            if case let .found(config, macName) = remote {
                self.appWorkspaceSource = macName
                self.appWorkspaceConfirm = config
            } else {
                self.appWorkspaceFetchFailure = ScreenWorkroomAppWorkspace.fromMacFailureMessage(lan: outcome, remote: remote)
            }
        }
    }

    /// The page asks the Macs it is connected to over its relay session (src/screenAppWorkspacePage.ts). Nothing the page
    /// says is trusted: a statement counts only when a Mac this phone pinned at Screen registration signed it over this nonce.
    /// When a Mac's card or row was tapped, only that Mac's statement counts; with none, any Mac registered here by QR.
    private func appWorkspaceThroughPage(preferring preferred: String?) async -> ScreenWorkroomAppWorkspace.Remote {
        let macs = ScreenWorkroomAppWorkspace.acceptedMacs(ScreenWorkroomConnector.shared.pinnedMacs(), preferring: preferred)
        var nonce = Data(count: 32)
        let random = nonce.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
        guard !macs.isEmpty, random == errSecSuccess, let web = webView, web.url?.scheme == "https" else { return .noAnswer }
        let answer = PageText()
        let json = await withCheckedContinuation { (continuation: CheckedContinuation<String?, Never>) in
            answer.continuation = continuation
            web.callAsyncJavaScript(ScreenWorkroomAppWorkspace.remoteScript,
                                    arguments: ["nonce": ScreenWorkroomDirect.base64URLEncode(nonce)], in: nil, in: .page
            ) { result in answer.finish((try? result.get()) as? String) }
            Task { @MainActor in
                try? await Task.sleep(for: Self.appWorkspacePageTimeout)
                answer.finish(nil)
            }
        }
        guard webView === web else { return .noAnswer }
        return ScreenWorkroomAppWorkspace.remote(answer: json, macs: macs, nonce: nonce, now: .now)
    }

    fileprivate func screenWorkroomListAsked() -> Int { screenWorkroomTaps.listAsked() }

    fileprivate func screenWorkroomListAnswered(_ reply: Any?, asked: Int) {
        runScreenWorkroomSteps(screenWorkroomTaps.listAnswered(ScreenWorkroomBridge.listedMacs(reply), asked: asked, now: .now))
    }

    private func runScreenWorkroomSteps(_ steps: [ScreenWorkroomBridge.RowTaps.Step]) {
        for step in steps {
            switch step {
            case .send(let macFp):
                guard ended == nil, let webView, let script = ScreenWorkroomBridge.openEventScript(macFp: macFp) else { continue }
                webView.evaluateJavaScript(script, completionHandler: nil)
            case .unlisted:
                if ended == nil { showWorkroomTapNotice(Self.screenWorkroomUnlistedNotice) }
            }
        }
    }

    func openPortalWorkroom(threads: Bool) {
        guard Self.presentsNativePickers(origin: origin, bundled: bundled != nil), ended == nil, let webView else { return }
        let pane = threads ? "threads" : "sessions"
        webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('agentstoz-open-workroom',{detail:'" + pane + "'}))", completionHandler: nil)
    }

    fileprivate func livePush(_ message: WKScriptMessage) async -> (Any?, String?) {
        guard Self.presentsNativePickers(origin: origin, bundled: bundled != nil), ended == nil,
              let webView, message.webView === webView, message.frameInfo.isMainFrame,
              pageOriginMatches(message.frameInfo.securityOrigin), let body = message.body as? [String: String] else {
            return (nil, "라이브 알림을 열 수 없는 화면입니다.")
        }
        let center = ScreenPushCenter.shared
        switch body["operation"] {
        case "pending" where body.count == 1:
            guard let pending = center.liveReport else { return (NSNull(), nil) }
            return (["mac": ScreenPushCenter.hex(pending.macFingerprint), "report": pending.report], nil)
        case "ack" where body.count == 3:
            guard let mac = body["mac"], let report = body["report"] else { return (nil, "알림 정보를 확인하세요.") }
            center.takeLiveReport(mac: mac, report: report)
            return (true, nil)
        case "sign" where body.count == 3:
            guard UIApplication.shared.applicationState == .active, let mac = body["mac"], let nonce = body["nonce"],
                  [mac, nonce].allSatisfy({ $0.utf8.count == 64 && $0.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) }),
                  let registered = ScreenMacStore.load().first(where: { $0.id == mac && $0.deviceID != nil
                      && center.subscribed.contains($0.pushKey) && !center.stale.contains($0.pushKey) }) else {
                return (nil, "이 Mac을 Mac 화면에 등록하고 알림 받기를 켜세요.")
            }
            do {
                let signer = try await FaceIDApprovedSigner.approve(dataRepresentation: registered.deviceKey,
                    reason: "\(registered.macName)의 아젠투지 라이브 완료 보고 알림을 이 기기에 연결합니다.",
                    authentication: registered.authentication)
                guard self.ended == nil, self.webView === webView else { return (nil, "모바일 작업 공간이 닫혔습니다.") }
                let bytes = Data("AgentsToZ Live push binding v1\n\(mac)\n\(nonce)".utf8)
                let proof = try await signer.signature(for: bytes).rawRepresentation
                return (["deviceKey": ScreenPushCenter.hex(signer.publicKey.x963Representation), "signature": ScreenPushCenter.hex(proof)], nil)
            } catch { return (nil, "알림 연결을 승인하지 못했습니다.") }
        default:
            return (nil, "라이브 알림 요청을 확인하세요.")
        }
    }

    // MARK: Tapped Workroom notice → this page
    //
    // Contract with the portal page (journey ④):
    //   page → native  agentstozWorkroomPush {operation:'bind', mac}   this page read that Mac's identity; true if stored
    //   native → page  Event 'agentstoz-workroom-push'                a tap waits (a wake-up only; no data in the script)
    //   page → native  agentstozWorkroomPush {operation:'ready'}       null or {id, tap:{mac, session, turn, kind}}, once
    //   page → native  agentstozWorkroomPush {operation:'ack', id}     true for the id in flight
    // A page that never asks (an older portal) or never acknowledges gets the plain notice instead. Nothing is resent.

    fileprivate func workroomPush(_ message: WKScriptMessage) -> (Any?, String?) {
        guard Self.presentsNativePickers(origin: origin, bundled: bundled != nil), ended == nil, wipeStage == nil,
              openedStoreIdentifier == WorkroomStoreWipe.currentIdentifier(for: workspace.webDataStoreIdentifier),
              let webView, message.webView === webView, message.frameInfo.isMainFrame,
              pageOriginMatches(message.frameInfo.securityOrigin), let body = message.body as? [String: String] else {
            return (nil, "워크룸 알림을 열 수 없는 화면입니다.")
        }
        switch body["operation"] {
        case "bind" where body.count == 2:
            guard let mac = body["mac"] else { break }
            return (bindWorkroomPushMac(mac), nil)
        case "ready" where body.count == 1:
            let tap = workroomPush.ready(now: Date())
            settleWorkroomPushTicks()
            guard let tap else { return (NSNull(), nil) }
            return (tap.envelope, nil)
        case "ack" where body.count == 2:
            guard let id = body["id"] else { break }
            let acknowledged = workroomPush.ack(id)
            settleWorkroomPushTicks()
            return (acknowledged, nil)
        default:
            break
        }
        return (nil, "워크룸 알림 요청을 확인하세요.")
    }

    /// Stored only for an internet workspace whose page loaded and which this phone keeps saved as exactly this one.
    private func bindWorkroomPushMac(_ mac: String) -> Bool {
        guard hasLoadedDocument, wipeStage == nil, WorkroomPushTap.isHex(mac, count: 64) else { return false }
        let saved = Self.savedWorkspaces
        let current: SavedWorkspace?
        switch workspace {
        case .bundled: current = saved.bundled
        case .web: current = saved.web
        case .lan: return false
        }
        guard current == workspace else { return false }
        return WorkroomPushBindings(store: UserDefaults.standard).bind(mac: mac, workspace: workspace, at: Date())
    }

    /// A tap routed to this workspace: handed to the page once when it asks, or the plain notice if it never does.
    func deliverWorkroomTap(_ tap: TappedWorkroomActivity) {
        guard wipeStage == nil else { return }
        if let scope = tap.publicWorkspaceScope, scope != publicWorkroomPushScope { return }
        guard ended == nil else { return showWorkroomTapNotice(tap.notice) }
        switch workroomPush.enqueue(tap.core, now: Date()) {
        case .dropped: return
        case .held: break
        case .wake: wakeWorkroomPushReceiver()
        }
        workroomPushNotices[tap.core.id] = tap.notice
        settleWorkroomPushTicks()
    }

    func showWorkroomTapNotice(_ notice: String) {
        workroomTapNotice = notice
    }

    private func wakeWorkroomPushReceiver() {
        guard Self.presentsNativePickers(origin: origin, bundled: bundled != nil), ended == nil, let webView else { return }
        webView.evaluateJavaScript("window.dispatchEvent(new Event('agentstoz-workroom-push'))", completionHandler: nil)
    }

    /// Forgets the notices of settled taps, and keeps a once-a-second check running while a tap still waits or is in flight.
    private func settleWorkroomPushTicks() {
        let live = Set([workroomPush.pendingTap?.id, workroomPush.inFlightID].compactMap { $0 })
        workroomPushNotices = workroomPushNotices.filter { live.contains($0.key) }
        guard workroomPush.needsTicks else {
            workroomPushTicks?.cancel()
            workroomPushTicks = nil
            return
        }
        guard workroomPushTicks == nil else { return }
        workroomPushTicks = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard !Task.isCancelled, let self else { return }
                if let due = self.workroomPush.tick(now: Date()), let notice = self.workroomPushNotices[due.id] {
                    self.workroomTapNotice = notice
                }
                if !self.workroomPush.needsTicks {
                    self.workroomPushTicks = nil
                    self.settleWorkroomPushTicks()
                    return
                }
            }
        }
    }

    // MARK: Shared photos → VOC composer
    //
    // Contract with the portal page (it implements the listener):
    //   page → native  agentstozVocShare {type:'ready'}            composer listener mounted
    //   native → page  CustomEvent 'agentstoz-voc-share' {detail:{id, createdAt, comment,
    //                  images:[{name, mime, dataBase64}]}}         one item at a time
    //   page → native  agentstozVocShare {type:'ack', id}          item taken; native deletes it
    // No ack within 30 s keeps the item for the next foreground.

    fileprivate func receiveVocShare(_ message: WKScriptMessage) {
        guard ended == nil, message.frameInfo.isMainFrame, pageOriginMatches(message.frameInfo.securityOrigin),
              let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "ready" where body.count == 1:
            vocShareReady = true
            deliverNextVocShare()
        case "ack" where body.count == 2:
            guard let id = body["id"] as? String, id == vocShareInFlight || vocShareDelivered.contains(id) else { return }
            if id == vocShareInFlight { vocShareTimeout?.cancel(); vocShareTimeout = nil; vocShareInFlight = nil }
            vocOutbox?.remove(id: id)
            deliverNextVocShare()
        default: return
        }
    }

    /// Called when the app comes to the front: a new share may be waiting.
    func vocShareForeground() {
        vocShareWaitsForForeground = false
        deliverNextVocShare()
    }

    private func resetVocShare() {
        vocShareReady = false; vocShareInFlight = nil; vocShareLoading = false; vocShareDelivered = []
        vocShareTimeout?.cancel(); vocShareTimeout = nil
    }

    private func deliverNextVocShare() {
        guard ended == nil, vocShareReady, vocShareInFlight == nil, !vocShareLoading, !vocShareWaitsForForeground,
              let outbox = vocOutbox, let web = webView else { return }
        vocShareLoading = true
        Task { [weak self] in
            // Up to 12 MB of JPEG plus its base64 form: read and encode off the main thread.
            let prepared: (id: String, json: String)?? = await Task.detached(priority: .userInitiated) {
                guard let item = outbox.pending().first else { return nil }
                guard let detail = try? outbox.eventDetail(for: item),
                      let data = try? JSONSerialization.data(withJSONObject: detail),
                      let json = String(data: data, encoding: .utf8) else {
                    outbox.remove(id: item.id) // unreadable: drop it rather than block the queue
                    return .some(nil)
                }
                return .some((item.id, json))
            }.value
            guard let self else { return }
            self.vocShareLoading = false
            guard self.ended == nil, self.vocShareReady, self.webView === web, self.vocShareInFlight == nil else { return }
            guard let next = prepared else { return } // outbox empty
            guard let pair = next else { self.deliverNextVocShare(); return }
            let id = pair.id, json = pair.json
            self.vocShareDelivered.insert(id)
            self.vocShareInFlight = id
            self.vocShareTimeout = Task { [weak self] in
                do { try await Task.sleep(for: Self.vocShareAckTimeout) } catch { return }
                guard let self, self.vocShareInFlight == id else { return }
                self.vocShareInFlight = nil; self.vocShareTimeout = nil
                self.vocShareWaitsForForeground = true
            }
            self.dispatchVocShare(json, to: web)
        }
    }

    private func dispatchVocShare(_ json: String, to web: WKWebView) {
        // JSONSerialization output is a JavaScript object literal; user text is never spliced in.
        web.evaluateJavaScript("window.dispatchEvent(new CustomEvent('agentstoz-voc-share',{detail:" + json + "}))", completionHandler: nil)
    }

    private func publishOAuth(state: String, code: String?, userCancelled: Bool = false) {
        let failure = userCancelled ? "NATIVE_AUTH_USER_CANCELLED" : "NATIVE_AUTH_CANCELLED_OR_INVALID"
        let detail: [String: String] = code.map { ["state": state, "code": $0] } ?? ["state": state, "error": failure]
        guard let data = try? JSONSerialization.data(withJSONObject: detail), let json = String(data: data, encoding: .utf8) else { return }
        webView?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('agentstoz-oauth-result',{detail:" + json + "}))", completionHandler: nil)
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        webView?.window ?? ASPresentationAnchor()
    }

    // WKWebView does not supply Safari's confirm/prompt UI. Without these
    // delegates, project creation and Git actions silently receive cancellation.
    private func presentJavaScriptDialog(_ kind: JavaScriptDialog.Kind, message: String,
                                         defaultText: String? = nil, web: WKWebView, frame: WKFrameInfo,
                                         completion: @escaping (String?) -> Void) {
        guard ended == nil, web === webView, frame.isMainFrame,
              let url = frame.request.url, WorkroomAddress.allowsResponse(url, origin: origin),
              activeJavaScriptDialog == nil, let window = web.window,
              let root = window.rootViewController else { completion(nil); return }
        var presenter = root
        while let next = presenter.presentedViewController { presenter = next }
        guard !(presenter is UIAlertController), !presenter.isBeingDismissed else { completion(nil); return }
        let dialog = JavaScriptDialog(kind: kind, message: String(message.prefix(8_000)))
        let alert = UIAlertController(title: kind == .confirm ? "작업 확인" : kind == .prompt ? "작업 내용 입력" : "작업 안내",
                                      message: dialog.message, preferredStyle: .alert)
        if kind == .prompt {
            alert.addTextField { field in
                field.text = String((defaultText ?? "").prefix(8_000))
                field.accessibilityIdentifier = "workroomJavaScriptInput"
                field.autocorrectionType = .no
                field.autocapitalizationType = .none
            }
        }
        if kind != .alert {
            let cancel = UIAlertAction(title: "취소", style: .cancel) { [weak self] _ in
                self?.completeJavaScriptDialog(dialog.id, response: nil)
            }
            alert.addAction(cancel)
        }
        let accept = UIAlertAction(title: "확인", style: .default) { [weak self, weak alert] _ in
            self?.completeJavaScriptDialog(dialog.id, response: kind == .prompt ? alert?.textFields?.first?.text ?? "" : "confirmed")
        }
        alert.addAction(accept)
        activeJavaScriptDialog = dialog; dialogController = alert; dialogCompletion = completion
        presenter.present(alert, animated: true)
    }

    func completeJavaScriptDialog(_ id: UUID, response: String?) {
        guard activeJavaScriptDialog?.id == id else { return }
        let completion = dialogCompletion, controller = dialogController
        activeJavaScriptDialog = nil; dialogCompletion = nil; dialogController = nil
        // A confirm can be followed immediately by a prompt in the same JS
        // action. Resume JavaScript after dismissal so the next dialog can open.
        if let controller, controller.presentingViewController != nil {
            controller.dismiss(animated: false) { completion?(response) }
        } else { completion?(response) }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor () -> Void) {
        presentJavaScriptDialog(.alert, message: message, web: webView, frame: frame) { _ in completionHandler() }
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor (Bool) -> Void) {
        presentJavaScriptDialog(.confirm, message: message, web: webView, frame: frame) { completionHandler($0 != nil) }
    }
    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor (String?) -> Void) {
        presentJavaScriptDialog(.prompt, message: prompt, defaultText: defaultText, web: webView, frame: frame, completion: completionHandler)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        guard ended == nil, let url = navigationAction.request.url,
              WorkroomAddress.allowsDocument(url, origin: origin, initialURL: initialURL,
                                             mainFrame: navigationAction.targetFrame?.isMainFrame == true) else {
            decisionHandler(.cancel)
            // A tapped `target=_blank` link leaves for the system browser; the web view itself stays locked. A main-frame
            // link does not: WebKit reports a scripted `a.click()` as `.linkActivated` too (`WorkroomExternalLink.Request`).
            if ended == nil, openExternally(navigationAction, request: .navigation(linkActivated: navigationAction.navigationType == .linkActivated, newWindow: navigationAction.targetFrame == nil)) { return }
            if loading { fail("허용된 작업 공간 밖으로의 페이지 이동을 차단했습니다.") }
            return
        }
        initialURL = nil // A reload cannot silently replay a consumed QR.
        decisionHandler(.allow)
    }
    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping @MainActor @Sendable (WKNavigationResponsePolicy) -> Void) {
        // WebKit hands a custom-scheme response over as a plain URLResponse, without a status code.
        // Only the bundled session accepts that, and only for its own scheme; a missing bundled file
        // is served as text/plain 404 and still fails the text/html check.
        let response = navigationResponse.response
        let statusOK = (response as? HTTPURLResponse).map { $0.statusCode == 200 }
            ?? (bundled != nil && response.url?.scheme == BundledPortalConfig.scheme)
        guard ended == nil, navigationResponse.isForMainFrame,
              statusOK, response.mimeType == "text/html",
              let url = response.url,
              WorkroomAddress.allowsResponse(url, origin: origin) else {
            decisionHandler(.cancel); fail("작업 공간의 서버 응답 또는 페이지 주소를 확인하지 못했습니다."); return
        }
        decisionHandler(.allow)
    }
    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        guard ended == nil, webView === self.webView, let navigation, navigation !== replacedNavigation else { return }
        invalidateCommunityRegistration()
        documentNavigation = navigation
    }
    private func isCurrentNavigation(_ navigation: WKNavigation?, in web: WKWebView) -> Bool {
        ended == nil && web === webView && navigation != nil && navigation === documentNavigation
    }
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guard isCurrentNavigation(navigation, in: webView) else { return }
        invalidateCommunityRegistration()
        screenViewerRequest = nil
        // A new document lists its Screen-registered Macs again before a 「워크룸」 tap reaches it.
        screenWorkroomTaps.documentCommitted()
        // A new document has to mount its composer and say `ready` again.
        resetVocShare()
        workroomPush.documentCommitted()
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard isCurrentNavigation(navigation, in: webView) else { return }
        clearSlowLoad()
        loading = false
        if usesInternet, !hasLoadedDocument, wipeStage == nil { Self.savedWorkspaces.commit(workspace) }
        hasLoadedDocument = true
        workroomPush.documentLoaded(now: Date())
        deliverNextVocShare()

    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard isCurrentNavigation(navigation, in: webView) else { return }
        failNavigation(error)
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        guard isCurrentNavigation(navigation, in: webView) else { return }
        failNavigation(error)
    }
    /// iOS often reclaims the page's process after an app switch. Reload by itself (once a minute at most; a page that
    /// has not loaded yet is not reloaded, it may still need its one-use QR) and only then admit a failure — one
    /// that says what happened instead of advising on the network.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard ended == nil, webView === self.webView else { return }
        let now = Date()
        guard hasLoadedDocument, WorkroomContentRecovery.mayReload(lastReload: lastContentReload, now: now) else {
            failureIsContentProcess = true
            fail("")
            return
        }
        lastContentReload = now
        // The dead document's dialog, sign-in and VOC hand-off go now, even when the reload waits for the foreground.
        releaseDocumentBoundState(signInNotice: WorkroomContentRecovery.signInCancelledMessage)
        if UIApplication.shared.applicationState == .active { reloadAfterContentProcess() } else { contentReloadPending = true }
    }
    /// Never a second web view. A popup comes only from a tap (`javaScriptCanOpenWindowsAutomatically` is off), so
    /// an external one (a bookmark, a deploy or GitHub link) opens in the system browser.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if ended == nil, webView === self.webView { _ = openExternally(navigationAction, request: .popup) }
        return nil
    }

    /// WebKit asks about a given tap through exactly one of the two delegates above (measured); the same address
    /// within a second is still opened once.
    private func openExternally(_ action: WKNavigationAction, request: WorkroomExternalLink.Request) -> Bool {
        let source: WKFrameInfo? = action.sourceFrame
        guard let source, source.isMainFrame, pageOriginMatches(source.securityOrigin), let url = action.request.url,
              let target = WorkroomExternalLink.target(url, origin: origin, request: request, sealed: !usesInternet) else { return false }
        let now = Date()
        if let last = lastExternalOpen, last.url == target, now.timeIntervalSince(last.at) < 1 { return true }
        lastExternalOpen = (target, now)
        UIApplication.shared.open(target)
        return true
    }
    /// Bluetooth headphones are heard, not spoken into (2026-10-08, AirPods Max: zero speech detected,
    /// the same voice without the headset worked). `.voiceChat` turns on Bluetooth HFP, which moves the
    /// microphone to the headset's narrowband call mic and the sound to call quality. With Bluetooth
    /// output connected, keep high-quality A2DP output and record from the iPhone's own microphone.
    /// Without it, nothing changes: `.voiceChat` keeps its echo cancellation for the speaker.
    static func configureVoiceAudioSession(_ audio: AVAudioSession) throws {
        let bluetooth: Set<AVAudioSession.Port> = [.bluetoothA2DP, .bluetoothHFP, .bluetoothLE]
        let headphones = audio.currentRoute.outputs.contains { bluetooth.contains($0.portType) }
        if headphones {
            try audio.setCategory(.playAndRecord, mode: .default,
                                  options: [.defaultToSpeaker, .allowBluetoothA2DP])
        } else {
            try audio.setCategory(.playAndRecord, mode: .voiceChat,
                                  options: [.defaultToSpeaker, .allowBluetoothHFP])
        }
        try audio.setActive(true)
        if headphones, let builtIn = audio.availableInputs?.first(where: { $0.portType == .builtInMic }) {
            try? audio.setPreferredInput(builtIn)
        }
    }
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping @MainActor @Sendable (WKPermissionDecision) -> Void) {
        // QR and voice capture start on user action, bound to this connection's HTTPS main frame.
        // `.prompt` makes WebKit ask again on every launch, so a microphone or camera the user already
        // allowed for this app is granted here; the OS prompt still guards the first use.
        guard (type == .camera || type == .microphone), frame.isMainFrame, pageOriginMatches(origin) else {
            decisionHandler(.deny)
            return
        }
        if type == .microphone {
            do {
                try Self.configureVoiceAudioSession(AVAudioSession.sharedInstance())
            } catch {
                decisionHandler(.deny)
                return
            }
            if AVAudioApplication.shared.recordPermission == .granted {
                decisionHandler(.grant)
                return
            }
        }
        // Same for the camera (the portal's 「작업 기기 연결 · QR 스캔」): granted to this app means granted here.
        if type == .camera, AVCaptureDevice.authorizationStatus(for: .video) == .authorized {
            decisionHandler(.grant)
            return
        }
        decisionHandler(.prompt)
    }
}

/// One text answer from the page, or nil (no answer in time). Resumes once, like `PageAnswer`.
@MainActor private final class PageText {
    var continuation: CheckedContinuation<String?, Never>?
    func finish(_ value: String?) { continuation?.resume(returning: value); continuation = nil }
}

/// Resumes once: whichever of the page's answer and the timeout comes first.
@MainActor private final class PageAnswer {
    var continuation: CheckedContinuation<Bool?, Never>?
    func finish(_ value: Bool?) { continuation?.resume(returning: value); continuation = nil }
}

/// WK retains handlers, so keep its reference to the connection owner weak.
private final class WorkroomLANConnectedHandler: NSObject, WKScriptMessageHandler {
    weak var owner: LANWorkroomSession?
    init(owner: LANWorkroomSession) { self.owner = owner }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        owner?.rememberConnectedLANWorkspace(message)
    }
}

private final class WorkroomOAuthHandler: NSObject, WKScriptMessageHandler {
    weak var owner: LANWorkroomSession?
    init(owner: LANWorkroomSession) { self.owner = owner }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        owner?.receiveOAuth(message)
    }
}

private final class WorkroomVocShareHandler: NSObject, WKScriptMessageHandler {
    weak var owner: LANWorkroomSession?
    init(owner: LANWorkroomSession) { self.owner = owner }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        owner?.receiveVocShare(message)
    }
}

/// 「개발자에게 로그 보내기」 on the phone (2026-11-22). Answers the portal with this app's own log lines — this process
/// only, AgentsToZ subsystems only, the last 30 minutes — plus the app and iOS versions. Nothing is sent from here: the
/// page redacts the text, shows it to the person and sends what they approve (`src/RemoteDeveloperLog.tsx`).
private final class WorkroomLivePushHandler: NSObject, WKScriptMessageHandlerWithReply {
    private weak var owner: LANWorkroomSession?
    init(owner: LANWorkroomSession) { self.owner = owner }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard let owner else { return (nil, "모바일 작업 공간이 닫혔습니다.") }
        return await owner.livePush(message)
    }
}

/// `agentstozWorkroomPush`: bind / ready / ack for a tapped Workroom notice (`LANWorkroomSession.workroomPush`).
private final class WorkroomPushTapHandler: NSObject, WKScriptMessageHandlerWithReply {
    private weak var owner: LANWorkroomSession?
    init(owner: LANWorkroomSession) { self.owner = owner }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard let owner else { return (nil, "모바일 작업 공간이 닫혔습니다.") }
        return owner.workroomPush(message)
    }
}

/// The embedded portal can ask whether the native chooser has another workspace. The choice,
/// its address, credentials and authorization stay in the native workspace and its own store.
private final class WorkroomCommunityEnrollmentHandler: NSObject, WKScriptMessageHandlerWithReply {
    private weak var owner: LANWorkroomSession?
    init(owner: LANWorkroomSession) { self.owner = owner }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard let owner, owner.bundled != nil, let web = owner.webView, web === message.webView,
              message.frameInfo.isMainFrame, owner.pageOriginMatches(message.frameInfo.securityOrigin),
              let action = message.body as? String else { return (false, nil) }
        if action == "invalidate" { owner.invalidateCommunityRegistration(); return (true, nil) }
        guard action == "open", let scope = try? await owner.liveCommunityScope() else { return (false, nil) }
        owner.communityRegistration = scope
        return (true, nil)
    }
}

private final class WorkroomSavedWorkspacesHandler: NSObject, WKScriptMessageHandlerWithReply {
    private weak var owner: LANWorkroomSession?
    init(owner: LANWorkroomSession) { self.owner = owner }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard let owner, owner.bundled != nil, owner.ended == nil, let web = owner.webView, message.webView === web,
              message.frameInfo.isMainFrame, owner.pageOriginMatches(message.frameInfo.securityOrigin),
              let action = message.body as? String else { return (false, nil) }
        switch action {
        case "available", "summary":
            let choices = await LANWorkroomSession.alternativeWorkspaces(to: owner.workspace)
            guard owner.webView === web, owner.ended == nil else { return (nil, "workspace ended") }
            if action == "available" { return (!choices.isEmpty, nil) }
            // Presence only. Screen devices, IDs and credentials stay in the native app. `communityMacPaired` only changes the
            // guide's words (the community opens the sheet's features, not the Workroom); it is left out when the store cannot be read.
            var summary: [String: Any] = ["alternateWorkspace": !choices.isEmpty, "screenMacRegistered": !ScreenMacStore.load().isEmpty]
            if let community = MobileUnifiedEnrollment.holdsAcceptedCommunityEnrollment() { summary["communityMacPaired"] = community }
            return (summary, nil)
        case "open":
            guard !owner.loading, UIApplication.shared.applicationState == .active else { return (false, nil) }
            // Answer from the list as it is now: with nothing else saved the sheet would not open, so refuse and let the
            // page fall back to its own words instead of a button that does nothing.
            let choices = await LANWorkroomSession.alternativeWorkspaces(to: owner.workspace)
            guard owner.webView === web, owner.ended == nil, !choices.isEmpty else { return (false, nil) }
            owner.savedWorkspacesRequested = true
            return (true, nil)
        default: return (false, nil)
        }
    }
}

/// `agentstozScreenAppWorkspace`: the https web portal of this session only. `available` answers one boolean (a direct Screen
/// registration is held here); `open`, on a person's tap with the app in front, switches to the app workspace for this portal.
/// No Mac name, key or fingerprint reaches the page; no connection is opened and no Face ID is asked.
private final class WorkroomScreenAppWorkspaceHandler: NSObject, WKScriptMessageHandlerWithReply {
    private weak var owner: LANWorkroomSession?
    init(owner: LANWorkroomSession) { self.owner = owner }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard let owner, ScreenWorkroomAppWorkspace.installs(bundled: owner.bundled != nil, origin: owner.origin), owner.ended == nil,
              let web = owner.webView, message.webView === web, message.frameInfo.isMainFrame,
              owner.pageOriginMatches(message.frameInfo.securityOrigin),
              let request = ScreenWorkroomAppWorkspace.Request.parse(message.body) else { return (false, nil) }
        let holds = PortalSchemeHandler.isAvailable && ScreenWorkroomConnector.holdsDirectRegistration()
        switch request {
        case .available:
            return (holds, nil)
        case .open:
            // Only raises the native confirmation (or the 「없습니다」 notice); the switch itself waits for the person's 「전환」.
            // Either alert means the app took the tap: answering false for the 「없습니다」 one made the page print its
            // failure line under that alert, while the alert's own 「등록된 Mac에서 설정 받기」 was still on offer (2026-12-20,
            // a second iPhone on TestFlight 4744 with no saved app workspace).
            guard holds, owner.requestAppWorkspace() else { return (false, nil) }
            return (true, nil)
        }
    }
}

/// `agentstozScreenWorkroom` (contract (b)): list / open / rpc / close for the Screen-registered Workroom. The bundled page of
/// this session only; everything else is refused before the connector sees it. Face ID is raised by `open` alone.
private final class WorkroomScreenWorkroomHandler: NSObject, WKScriptMessageHandlerWithReply {
    private weak var owner: LANWorkroomSession?
    init(owner: LANWorkroomSession) { self.owner = owner }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard let owner, owner.bundled != nil, owner.ended == nil, let web = owner.webView, message.webView === web,
              message.frameInfo.isMainFrame, owner.pageOriginMatches(message.frameInfo.securityOrigin) else {
            return (nil, "워크룸을 열 수 없는 화면입니다.")
        }
        let body = message.body
        let listing = (body as? [String: Any])?["op"] as? String == "list"
        // Taken before the answer: a list already on its way when a 「워크룸」 tap is sent is not the page's answer to that tap.
        let asked = listing ? owner.screenWorkroomListAsked() : 0
        let reply = await ScreenWorkroomConnector.shared.handle(body)
        if listing, owner.webView === web, owner.ended == nil { owner.screenWorkroomListAnswered(reply, asked: asked) }
        return (reply, nil)
    }
}

private final class WorkroomDiagnosticLogsHandler: NSObject, WKScriptMessageHandlerWithReply {
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard message.frameInfo.isMainFrame else { return (nil, "main frame only") }
        let log = await Task.detached(priority: .userInitiated) { DiagnosticLogReader.recentText() }.value
        let info = Bundle.main.infoDictionary
        let version = "\(info?["CFBundleShortVersionString"] as? String ?? "?") (\(info?["CFBundleVersion"] as? String ?? "?"))"
        return (["appVersion": version, "osVersion": "iOS \(UIDevice.current.systemVersion)", "log": log], nil)
    }
}

enum DiagnosticLogReader {
    static let maxChars = 200_000

    /// Newest lines last; the oldest are dropped first when the text is over `maxChars`.
    static func recentText(since: Date = Date().addingTimeInterval(-30 * 60)) -> String {
        do {
            let store = try OSLogStore(scope: .currentProcessIdentifier)
            let entries = try store.getEntries(at: store.position(date: since),
                                               matching: NSPredicate(format: "subsystem BEGINSWITH %@", "com.intenet."))
            let time = DateFormatter()
            time.locale = Locale(identifier: "en_US_POSIX")
            time.dateFormat = "HH:mm:ss.SSS"
            var lines: [String] = []
            for case let entry as OSLogEntryLog in entries {
                lines.append("\(time.string(from: entry.date)) \(label(entry.level)) \(entry.subsystem):\(entry.category) \(entry.composedMessage)")
            }
            var size = lines.reduce(0) { $0 + $1.count + 1 }
            var first = 0
            while size > maxChars, first < lines.count { size -= lines[first].count + 1; first += 1 }
            return first < lines.count ? lines[first...].joined(separator: "\n") : "(최근 30분 동안 남은 앱 로그가 없습니다)"
        } catch {
            return "(앱 로그를 읽지 못함: \(error.localizedDescription))"
        }
    }

    private static func label(_ level: OSLogEntryLog.Level) -> String {
        switch level {
        case .debug: "D"
        case .info: "I"
        case .notice: "N"
        case .error: "E"
        case .fault: "F"
        default: "-"
        }
    }
}

@MainActor
private final class WorkroomPeerApprovalHandler: NSObject, WKScriptMessageHandlerWithReply {
    private struct Registration: Codable {
        let key: Data
        var hostKey: Data?
        var hostName: String?
    }
    weak var owner: LANWorkroomSession?
    private var busy = false
    init(owner: LANWorkroomSession) { self.owner = owner }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard let owner, let web = owner.webView, allowed(message, owner: owner, web: web), !busy,
              let body = message.body as? [String: Any], let op = body["op"] as? String,
              let hostId = body["hostId"] as? String, UUID(uuidString: hostId)?.uuidString.lowercased() == hostId else {
            return (nil, "워크룸 재인증을 처리할 수 없는 화면입니다.")
        }
        busy = true
        defer { busy = false }
        do {
            switch op {
            case "local":
                guard Set(body.keys) == ["op", "hostId"] else { throw WorkroomPeerApprovalError.malformed }
                // 「기기 암호도 허용」 is read now: biometrics only unless the person turned it on (then iOS may take the passcode).
                let policy = PhoneUnlock.policy(at: .lanWorkroomReopen)
                let context = LAContext()
                defer { context.invalidate() }
                if policy == .deviceOwnerAuthenticationWithBiometrics { context.localizedFallbackTitle = "" }
                let confirmed = try await context.evaluatePolicy(policy, localizedReason: "이 워크룸을 다시 엽니다.")
                guard confirmed, allowed(message, owner: owner, web: web, foregroundOnly: false) else { throw CancellationError() }
                return (true, nil)
            case "prepare":
                guard Set(body.keys) == ["op", "hostId"] else { throw WorkroomPeerApprovalError.malformed }
                let registration: Registration
                if let saved = try read(hostId) {
                    registration = saved
                } else {
                    registration = Registration(key: try WorkroomPeerBiometricApproval.createKey())
                    try write(registration, hostId)
                }
                let publicKey = try WorkroomPeerBiometricApproval.publicKey(for: registration.key)
                return (["publicKey": ScreenCommunityRequest.base64(publicKey)], nil)
            case "pin":
                guard Set(body.keys) == ["op", "hostId", "hostPublicKey", "fingerprint", "hostName"],
                      let encoded = body["hostPublicKey"] as? String, let fingerprint = body["fingerprint"] as? String,
                      let hostName = body["hostName"] as? String, !hostName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                      hostName.utf8.count <= 240, var registration = try read(hostId) else { throw WorkroomPeerApprovalError.malformed }
                let hostKey = try ScreenCommunityRequest.decodeBase64(encoded, max: 87)
                _ = try P256.Signing.PublicKey(x963Representation: hostKey)
                let key = try WorkroomPeerBiometricApproval.publicKey(for: registration.key)
                let actual = SHA256.hash(data: key).map { String(format: "%02x", $0) }.joined()
                guard actual == fingerprint, registration.hostKey == nil || registration.hostKey == hostKey else {
                    throw WorkroomPeerApprovalError.wrongHost
                }
                registration.hostKey = hostKey
                registration.hostName = String(hostName.unicodeScalars.filter {
                    $0.properties.generalCategory != .control && $0.properties.generalCategory != .format
                }.prefix(60))
                try write(registration, hostId)
                return (true, nil)
            case "approve":
                guard Set(body.keys) == ["op", "hostId", "challenge", "hostSignature"],
                      let challenge = body["challenge"] as? [String: Any], let signature = body["hostSignature"] as? String,
                      let registration = try read(hostId), let hostKey = registration.hostKey else {
                    throw WorkroomPeerApprovalError.wrongHost
                }
                let request = try WorkroomPeerApprovalChallenge(json: JSONSerialization.data(withJSONObject: challenge))
                let proof = try await WorkroomPeerBiometricApproval.approve(request, hostSignature: signature,
                    enrolledHostId: hostId, hostPublicKey: hostKey, enrolledKey: registration.key, hostDisplayName: registration.hostName)
                guard allowed(message, owner: owner, web: web, foregroundOnly: false) else { throw CancellationError() }
                return (["nonce": proof.nonce, "signature": proof.signature], nil)
            default: throw WorkroomPeerApprovalError.malformed
            }
        } catch {
            return (nil, "워크룸 재인증 승인을 확인하지 못했습니다.")
        }
    }

    private func allowed(_ message: WKScriptMessage, owner: LANWorkroomSession, web: WKWebView, foregroundOnly: Bool = true) -> Bool {
        let state = UIApplication.shared.applicationState
        return owner.bundled != nil && owner.ended == nil && owner.webView === web && message.webView === web &&
            web.window != nil && (foregroundOnly ? state == .active : state != .background) &&
            message.frameInfo.isMainFrame && owner.pageOriginMatches(message.frameInfo.securityOrigin)
    }

    private func query(_ hostId: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "com.intenet.agentstoz.mobile.workroom-peer-approval",
         kSecAttrAccount as String: hostId, kSecAttrSynchronizable as String: false]
    }

    private func read(_ hostId: String) throws -> Registration? {
        var request = query(hostId)
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data, data.count <= 4096 else {
            throw WorkroomPeerApprovalError.malformed
        }
        return try JSONDecoder().decode(Registration.self, from: data)
    }

    private func write(_ registration: Registration, _ hostId: String) throws {
        let key = query(hostId)
        let attributes = [kSecValueData as String: try JSONEncoder().encode(registration)]
        let status = SecItemUpdate(key as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var item = key.merging(attributes) { _, new in new }
            item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw WorkroomPeerApprovalError.malformed }
        } else if status != errSecSuccess {
            throw WorkroomPeerApprovalError.malformed
        }
    }
}

private final class WorkroomCommunityPresentationHandler: NSObject, WKScriptMessageHandler {
    weak var owner: LANWorkroomSession?
    init(owner: LANWorkroomSession) { self.owner = owner }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        owner?.receiveCommunityPresentation(message)
    }
}

private struct WorkroomWebSurface: UIViewRepresentable {
    let webView: WKWebView
    func makeUIView(context: Context) -> WKWebView { webView }
    func updateUIView(_ view: WKWebView, context: Context) {}
}

struct LANWorkroomView: View {
    @ObservedObject var session: LANWorkroomSession
    var phoneBrowserSession: MobileAZBrowserSession? = nil
    @Environment(\.scenePhase) private var scenePhase
    @State private var showingConnection = false
    /// The page asked for the other saved workspaces (Home's 「다른 작업 공간으로 전환」): the sheet shows only that list, not
    /// the scanner and the destructive wipe of 연결 설정 (phone wave 2, HT-06).
    @State private var savedWorkspacesOnly = false
    /// 「Mac 화면」 lives on the app's first screen, which this saved workspace covers as soon as the app opens.
    @State private var showingScreens = false
    @State private var initialScreenFingerprint: String?
    @State private var directScreen: ScreenViewerDestination?
    private struct WaitingViewer: Equatable {
        let workspace: UUID
        let request: ScreenViewerHandoff.Request
    }
    @State private var waitingViewer: WaitingViewer?
    @State private var screenCommunity = MobileScreenCommunity.shared
    @AppStorage("screenControl.connectionRoute") private var legacyScreenRoute = ScreenConnectionRoute.automatic
    @AppStorage("screenControl.macDisplayNames") private var screenDisplayNames = "{}"
    @State private var showingFleetAsk = false
    @State private var showingRemoteWork = false
    @State private var showingPhoneBrowser = false
    @State private var localPhoneBrowserSession = MobileAZBrowserSession()
    @State private var showingMacBrowser = false
    @State private var workroomAfterRemoteWork: Bool?
    @State private var confirmingDisconnect = false
    @State private var disconnecting = false
    /// 「다른 연결 QR 스캔」 closes this sheet first; the workroom closes once the sheet is gone.
    @State private var scanAfterSheet = false
    /// 「다른 작업 공간 열기」 closes this sheet first; the other saved workspace opens once the workroom has closed.
    @State private var openAfterSheet: SavedWorkspace?
    @State private var alternativeWorkspaces: [SavedWorkspace] = []
    let onReconnect: () -> Void
    let onDone: () -> Void
    /// Opens another saved workspace when the page is slow or unavailable and from connection settings.
    var onOpenSaved: ((SavedWorkspace) -> Void)? = nil
    /// A Mac-screen registration QR the iPhone Camera opened the app with while this workspace was open. It is shown in
    /// this page's own 「Mac 화면」 sheet, which turns into the registration in place, so the workspace page and its
    /// draft stay as they are (closing the workroom would end the page).
    var screenInvite: Binding<String?> = .constant(nil)
    var phoneInvite: Binding<CommunityPhoneInvite?> = .constant(nil)
    @State private var screenRegistration: RegistrationInvite?
    @State private var screenRegistrationBusy = false
    @State private var screenRejection: String?
    /// The registration QR arrived over 「연결 설정」: 「Mac 화면」 opens once that sheet has gone.
    @State private var screensAfterSheet = false
    /// 「Mac 화면」 was closed from inside and is still going away, until its `onDismiss`. iOS drops a presentation made
    /// meanwhile (ScreenMacsSection, 2026-10-25), so a Workroom notice raised in that window waits for the sheet to be gone:
    /// the list that decides a 「워크룸」 tap can answer within the dismissal (no other registered Mac, or all found nearby).
    @State private var screensSheetLeaving = false
    var body: some View {
        NavigationStack { workspacePresentations }.interactiveDismissDisabled()
            // The same-Wi-Fi page's 「QR로 다시 연결」/「처음 화면으로」 after its own 「연결 해제」: forget this connection on the
            // phone as 「이 앱의 연결 정보 지우기」 does, then open the scanner or the first screen.
            .onChange(of: session.pageExit) { _, exit in
                guard let exit, !disconnecting else { return }
                disconnecting = true
                Task {
                    await session.disconnect()
                    disconnecting = false
                    if exit == .rescan { onReconnect() } else { onDone() }
                }
            }
    }

    /// The https web portal has no Screen Workroom bridge: there 「워크룸」 switches to the app workspace (on this tap), where the
    /// Screen card opens the Workroom. Never a connection or Face ID here (2026-12-17, iPhone 17 Pro, TestFlight 4583).
    private var webPortalScreenWorkroomOpener: ScreenWorkroomOpener? {
        guard ScreenWorkroomAppWorkspace.installs(bundled: false, origin: session.origin), onOpenSaved != nil else { return nil }
        return ScreenWorkroomOpener { macFp in
            session.preferAppWorkspaceMac(macFp)
            guard session.requestAppWorkspace() else {
                screenRejection = LANWorkroomSession.screenWorkroomPageDownNotice
                return
            }
            screensSheetLeaving = true
            showingScreens = false
        }
    }

    private var retryPageButton: some View {
        Button("다시 연결") { session.retry() }
            .buttonStyle(.borderedProminent).accessibilityIdentifier("workroomRetryPage")
    }

    @ViewBuilder private var savedWorkspaceRecoveryButton: some View {
        let saved = LANWorkroomSession.savedWorkspaces
        let prior = saved.resumeTarget.flatMap { $0.webDataStoreIdentifier == session.workspace.webDataStoreIdentifier ? nil : $0 }
        if let onOpenSaved, let other = prior ?? saved.alternative(to: session.workspace) {
            let fromLANToInternet = !session.usesInternet && !other.isLAN
            Button(fromLANToInternet ? "내 작업 공간(인터넷) 열기" : other.openLabel) { onOpenSaved(other) }
                .accessibilityIdentifier(fromLANToInternet ? "workroomOpenInternetWorkspace" : "workroomLoadOpenSavedWorkspace")
        }
    }

    private var workspaceAndScreenSheets: some View {
            VStack(spacing: 0) {
                if let reason = session.ended {
                    ContentUnavailableView {
                        Label("연결 상태 확인", systemImage: "wifi.exclamationmark")
                    } description: {
                        Text(reason == .failed ? session.failureMessage : reason.message)
                    } actions: {
                        // Nothing to reload after 연결 해제: 「다시 연결」 did nothing there (`retry()` refuses it).
                        if reason != .disconnected { retryPageButton }
                        Button("QR 스캔", action: onReconnect).buttonStyle(.borderedProminent).accessibilityIdentifier("workroomReconnect")
                        if reason == .failed { savedWorkspaceRecoveryButton }
                        Button("돌아가기", action: onDone)
                    }.accessibilityIdentifier("workroomEnded")
                } else if let web = session.webView {
                    if session.showsProjectReconnectNotice {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("이전 버전의 작업 공간 연결").font(.headline)
                            Text("이 버전은 데이터 프로젝트마다 로그인을 따로 저장합니다. 로그인을 요청하면 기존 계정으로 로그인하세요. 전에 연결한 Mac이 보이지 않을 때만 그 Mac의 ‘다른 기기 추가 (새 QR)’로 한 번 연결하세요. 이후 같은 작업 공간을 열면 그 Mac의 연결이 이어집니다.")
                                .font(.subheadline)
                            Button("확인") { session.showsProjectReconnectNotice = false }
                        }.padding(8).accessibilityIdentifier("workroomProjectReconnectNotice")
                    }
                    if session.loadIsSlow {
                        VStack(spacing: 8) {
                            ProgressView("작업 공간을 여는 데 시간이 걸리고 있습니다.")
                            retryPageButton
                            savedWorkspaceRecoveryButton
                        }.padding(8).accessibilityIdentifier("workroomSlowLoad")
                    } else if session.loading {
                        ProgressView("작업 공간 여는 중").padding(8)
                    }
                    if waitingViewer != nil {
                        HStack {
                            ProgressView()
                            Text("연결할 Mac을 확인하고 있습니다.")
                            Spacer()
                            Button("취소") { cancelWaitingViewer() }
                        }.padding(8).accessibilityIdentifier("workroomViewerPending")
                    }
                    WorkroomWebSurface(webView: web).accessibilityIdentifier("lanWorkroomWebView")
                }
            }
            .alert("로그인 연결 확인", isPresented: Binding(get: { session.authenticationIssue != nil }, set: { if !$0 { session.authenticationIssue = nil } })) {
                Button("확인") { session.authenticationIssue = nil }
            } message: { Text(session.authenticationIssue ?? "") }
            .navigationTitle("내 작업 공간").navigationBarTitleDisplayMode(.inline)
            // Three unlabeled glyphs read as decoration (2026-12-01 phone audit). One 「Mac」 menu names each item in words (「Mac 화면」
            // keeps its full name: shared guidance sends the person to 「Mac 화면」 › 「알림 받기」). The
            // items keep their identifiers, and the menu itself is `workroomMacMenu`.
            .toolbar {
                Menu {
                    Button("Mac 화면", systemImage: "display") { showingScreens = true }
                        .accessibilityIdentifier("workroomScreenMacs")
                    Button("AZ 브라우저", systemImage: "globe") { MobileAZBrowser.present($showingPhoneBrowser) }
                        .accessibilityIdentifier("workroomAZBrowser")
                    Button("Mac 브라우저", systemImage: "safari") { showingMacBrowser = true }
                        .accessibilityIdentifier("workroomMacBrowser")
                    Button("연결 설정", systemImage: "slider.horizontal.3") { showingConnection = true }
                        .accessibilityIdentifier("workroomConnectionSettings")
                } label: {
                    Label("Mac", systemImage: "desktopcomputer").labelStyle(.titleAndIcon)
                }
                .accessibilityIdentifier("workroomMacMenu")
            }
            .sheet(isPresented: $showingPhoneBrowser) {
                MobileAZBrowser(session: phoneBrowserSession ?? localPhoneBrowserSession, openedFromWorkroom: true)
            }
            .sheet(isPresented: $showingMacBrowser) { CommunityActionsView(browserOnly: true) }
            .sheet(isPresented: $showingScreens, onDismiss: {
                screenRegistration = nil; screenRegistrationBusy = false; screenRejection = nil; initialScreenFingerprint = nil
                // The sheet is gone: a Workroom notice held while it was leaving (`workroomTapNoticePresented`) shows now.
                screensSheetLeaving = false
            }) {
                if let invite = screenRegistration {
                    ScreenRegistrationSheet(invite: invite, busy: $screenRegistrationBusy) { saved in
                        _ = try ScreenMacStore.register(saved)
                    }
                    .id(invite.code.id)
                } else {
                    NavigationStack {
                        List {
                            if let screenRejection {
                                Section { Text(screenRejection).font(.subheadline).foregroundStyle(.secondary) }
                            }
                            ScreenMacsSection(scannedInvite: .constant(nil), initialViewerFingerprint: initialScreenFingerprint, showsHeader: false)
                        }
                            // 「워크룸」 on a QR-registered Mac row: this bundled page opens that Mac's Workroom (Face ID there).
                            .environment(\.openScreenWorkroom, session.bundled == nil ? webPortalScreenWorkroomOpener : ScreenWorkroomOpener { macFp in
                                // The sheet closes only for a tap the page can take; otherwise it stays and says why.
                                guard session.requestScreenWorkroom(macFp: macFp) else {
                                    screenRejection = LANWorkroomSession.screenWorkroomPageDownNotice
                                    return
                                }
                                // What this tap comes to may be said before the sheet is gone: the notice waits for `onDismiss`.
                                screensSheetLeaving = true
                                showingScreens = false
                            })
                            .navigationTitle("Mac 화면").navigationBarTitleDisplayMode(.inline)
                            .toolbar { Button("닫기") { screensSheetLeaving = true; showingScreens = false }.accessibilityIdentifier("screenMacsClose") }
                    }
                }
            }
            .fullScreenCover(item: $directScreen, onDismiss: { receiveScreenInvite(screenInvite.wrappedValue) }) { target in
                ScreenViewerReopening { reopen in
                    switch target {
                    case let .community(peer, nearby):
                        return ScreenViewerView(mac: screenDisplayMac(peer.mac), route: .automatic, communityTarget: peer.peer,
                                         qrMac: nearby.map(screenDisplayMac), nearbyFirst: true, reopen: reopen)
                    case let .paired(mac):
                        return ScreenViewerView(mac: screenDisplayMac(mac), route: mac.connectionRoute ?? legacyScreenRoute, reopen: reopen)
                    }
                }
            }
    }

    private var appWorkspaceConfirmPresented: Binding<Bool> {
        let sheetLeaving = screensSheetLeaving
        return Binding(get: { session.appWorkspaceConfirm != nil && !sheetLeaving }, set: { if !$0 { session.appWorkspaceConfirm = nil } })
    }

    /// The Workroom notice, shown only once 「Mac 화면」 is gone: one raised while that sheet is going away stays in the
    /// session and is presented from the sheet's `onDismiss` (which clears `screensSheetLeaving`), not over the leaving sheet.
    private var workroomTapNoticePresented: Binding<Bool> {
        let sheetLeaving = screensSheetLeaving
        return Binding(get: { session.workroomTapNotice != nil && !sheetLeaving }, set: { if !$0 { session.workroomTapNotice = nil } })
    }

    private var workspacePresentations: some View {
        workspaceAndScreenSheets
            .onChange(of: screenCommunity.unified.screenTargets.map(\.id)) { _, ids in
                if case let .community(target, _)? = directScreen, !ids.contains(target.id) { directScreen = nil }
            }
            .onChange(of: screenCommunity.macs.map(\.id)) { _, ids in
                if case let .paired(mac)? = directScreen, mac.communityID != nil, !ids.contains(mac.id) { directScreen = nil }
            }
            .onChange(of: session.fleetAskRequested) { _, requested in
                guard requested else { return }
                session.clearFleetAskRequest()
                if scenePhase == .active, directScreen == nil, !showingScreens, !showingConnection, !showingRemoteWork, !showingPhoneBrowser, !showingMacBrowser { showingFleetAsk = true }
            }
            .onChange(of: session.screenMacsRequested) { _, requested in
                guard requested else { return }
                session.clearScreenMacsRequest()
                cancelWaitingViewer()
                if canPresentScreens { showScreenPicker(fingerprint: nil) }
            }
            .onChange(of: session.screenViewerRequest) { _, request in
                waitingViewer = nil
                if let request { presentViewer(request) }
            }
            .onChange(of: waitingViewerStep) { _, _ in
                if let waiting = waitingViewer, waiting.workspace == session.id { presentViewer(waiting.request) }
            }
            .onChange(of: session.id) { _, _ in waitingViewer = nil }
            .onChange(of: canPresentScreens) { _, available in
                if !available { cancelWaitingViewer() }
            }
            .onDisappear { cancelWaitingViewer() }
            .task(id: waitingViewer) {
                guard let waiting = waitingViewer else { return }
                do { try await Task.sleep(for: ScreenViewerHandoff.directWaitLimit) } catch { return }
                guard !Task.isCancelled, waitingViewer == waiting, waiting.workspace == session.id else { return }
                presentViewer(waiting.request, expired: true)
            }
            .sheet(isPresented: $showingFleetAsk) { CommunityActionsView(fleetOnly: true) }
            .sheet(item: $session.communityRegistration) { scope in
                PublicCommunityEnrollmentSheet(owner: session, initial: scope)
            }
            .sheet(item: phoneInvite) { invite in CommunityPhoneInviteSheet(invite: invite) }
            // A tapped Workroom notice this workspace does not open (RemoteHomeView routes every tap): which Mac it came from.
            .alert("워크룸 알림", isPresented: workroomTapNoticePresented) {
                Button("확인") { session.workroomTapNotice = nil }
            } message: { Text(session.workroomTapNotice ?? "") }
            // A link opened from another app that this app cannot use: said here, where the person is looking.
            .alert("이 링크는 열 수 없습니다", isPresented: Binding(get: { session.openedLinkIssue != nil }, set: { if !$0 { session.openedLinkIssue = nil } })) {
                Button("확인") { session.openedLinkIssue = nil }.accessibilityIdentifier("workroomOpenedLinkIssueDismiss")
            } message: { Text(session.openedLinkIssue ?? "") }
            // The web portal asked to switch (its card, or 「워크룸」 on a Mac row): the person decides here, seeing which page
            // asked and which workspace opens. Shown once 「Mac 화면」 is gone, like the Workroom notice.
            .alert(ScreenWorkroomAppWorkspace.confirmTitle, isPresented: appWorkspaceConfirmPresented, presenting: session.appWorkspaceConfirm) { config in
                Button(ScreenWorkroomAppWorkspace.confirmAction) {
                    session.appWorkspaceConfirm = nil
                    // The same switch as 연결 설정 → 「앱 작업 공간 열기」: the cover closes, then the app workspace opens.
                    onOpenSaved?(.bundled(config))
                }.accessibilityIdentifier("workroomAppWorkspaceSwitch")
                Button("취소", role: .cancel) { session.appWorkspaceConfirm = nil }
            } message: { config in
                // A registered Mac sent it (「등록된 Mac에서 설정 받기」): name that Mac; otherwise the page that asked.
                Text(session.appWorkspaceSource.map { ScreenWorkroomAppWorkspace.confirmMessage(fromMac: $0, target: config) }
                     ?? ScreenWorkroomAppWorkspace.confirmMessage(pageOrigin: session.origin, target: config))
            }
            .alert(ScreenWorkroomAppWorkspace.missingTitle, isPresented: Binding(get: { session.appWorkspaceMissing && !screensSheetLeaving },
                                                                                  set: { if !$0 { session.appWorkspaceMissing = false } })) {
                // No QR at the Mac: the Mac this phone is Screen-registered with sends the same public values (2026-12-17).
                Button(ScreenWorkroomAppWorkspace.fromMacAction) {
                    session.appWorkspaceMissing = false
                    session.fetchAppWorkspaceFromMac()
                }.accessibilityIdentifier("workroomAppWorkspaceFromMac")
                Button("닫기", role: .cancel) { session.appWorkspaceMissing = false }
            } message: { Text(ScreenWorkroomAppWorkspace.missingMessage) }
            .alert(ScreenWorkroomAppWorkspace.fromMacFailureTitle, isPresented: Binding(get: { session.appWorkspaceFetchFailure != nil },
                                                                                         set: { if !$0 { session.appWorkspaceFetchFailure = nil } })) {
                Button("확인") { session.appWorkspaceFetchFailure = nil }.accessibilityIdentifier("workroomAppWorkspaceFromMacFailure")
            } message: { Text(session.appWorkspaceFetchFailure ?? "") }
            .overlay {
                if session.appWorkspaceFetching {
                    ProgressView(ScreenWorkroomAppWorkspace.fromMacProgress)
                        .padding(20)
                        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
                        .accessibilityIdentifier("workroomAppWorkspaceFromMacProgress")
                }
            }
            .onChange(of: session.savedWorkspacesRequested) { _, requested in
                guard requested else { return }
                session.savedWorkspacesRequested = false
                guard canPresentScreens, onOpenSaved != nil else { return }
                // The page asked after its own 'available'; a workspace may have gone since. Read the list again and open
                // the saved-only sheet only when it holds something to pick (and nothing else opened meanwhile).
                Task {
                    let choices = await LANWorkroomSession.alternativeWorkspaces(to: session.workspace)
                    guard !choices.isEmpty, canPresentScreens, onOpenSaved != nil else { return }
                    alternativeWorkspaces = choices; savedWorkspacesOnly = true; showingConnection = true
                }
            }
            .onChange(of: session.remoteWorkRequested) { _, requested in
                guard requested else { return }
                session.clearRemoteWorkRequest()
                if scenePhase == .active, directScreen == nil, !showingScreens, !showingConnection, !showingFleetAsk, !showingPhoneBrowser, !showingMacBrowser { showingRemoteWork = true }
            }
            .sheet(isPresented: $showingRemoteWork, onDismiss: {
                if let threads = workroomAfterRemoteWork {
                    workroomAfterRemoteWork = nil
                    session.openPortalWorkroom(threads: threads)
                }
            }) {
                CommunityActionsView(remoteWork: true, onOpenWorkspace: { workroomAfterRemoteWork = $0 })
            }
            .onChange(of: screenInvite.wrappedValue, initial: true) { _, text in receiveScreenInvite(text) }
            .sheet(isPresented: $showingConnection, onDismiss: {
                savedWorkspacesOnly = false
                if screensAfterSheet { screensAfterSheet = false; showingScreens = true }
                if scanAfterSheet { scanAfterSheet = false; onReconnect() }
                if let other = openAfterSheet { openAfterSheet = nil; onOpenSaved?(other) }
            }) {
                NavigationStack {
                    List {
                        if let stage = session.wipeStage {
                            Section { ProgressView(stage.label).accessibilityIdentifier("workroomWipeProgress") }
                        }
                        Section("현재 작업 공간") {
                            ForEach(session.connectionSummary, id: \.self) { Text($0).font(.callout).textSelection(.enabled) }
                            Text("탭 이동이나 앱을 잠시 닫아도 연결 정보와 실행 중인 작업은 유지됩니다.").font(.subheadline).foregroundStyle(.secondary)
                        }
                        // The workspace saved last is the one reopened, so on the same Wi‑Fi a live LAN page kept the saved
                        // internet workspace out of reach (and the other way round): switch here.
                        if onOpenSaved != nil, !alternativeWorkspaces.isEmpty {
                            Section {
                                ForEach(Array(alternativeWorkspaces.enumerated()), id: \.offset) { _, other in
                                    Button { openAfterSheet = other; showingConnection = false } label: {
                                        VStack(alignment: .leading, spacing: 2) {
                                            Label(other.openLabel, systemImage: other.isLAN ? "wifi" : "square.grid.2x2")
                                            Text(other.hostLabel).font(.caption).foregroundStyle(.secondary)
                                        }
                                    }
                                    .disabled(disconnecting).accessibilityIdentifier("workroomOpenOtherSavedWorkspace")
                                }
                            } footer: {
                                Text("이 기기에 저장된 다른 작업 공간으로 바꿉니다. 현재 로그인·기기 연결 정보는 유지됩니다. 데이터 연결 뒤 QR 안내가 보이면 웹 포털의 저장된 연결을 먼저 확인하세요. 저장된 연결도 만료되었거나 Mac에서 해제했다면 다시 승인이 필요합니다.")
                            }
                        } else if savedWorkspacesOnly {
                            // The sheet's own reload found nothing (a workspace removed while it was open): say so.
                            Section {
                                Text("이 기기에 저장된 다른 작업 공간이 없습니다.").font(.subheadline).foregroundStyle(.secondary)
                                    .accessibilityIdentifier("workroomNoOtherSavedWorkspace")
                            }
                        }
                        if !savedWorkspacesOnly {
                            Section {
                                Text("같은 연결에 다른 작업 기기를 더하려면 작업 공간 워크룸 탭의 「작업 기기 연결 · QR 스캔」을 쓰세요. 이미 연결된 Mac이 있으면 ‘더보기 → 연결 정보’ 안에 있습니다. 기기별 작업 권한은 해당 컴퓨터에서 관리합니다.").font(.subheadline)
                            }
                            // The bundled portal's own scanner refuses a QR for another data connection (backend project) and points
                            // here. Without this the only way back to the app's scanner was deleting the sign-in:
                            // the workroom covers the first screen and a relaunch restores it. `onReconnect` only
                            // ends this page (`end(.disconnected)`); the saved workspace and its WK store stay.
                            Section {
                                Button("QR 스캔", systemImage: "qrcode.viewfinder") { scanAfterSheet = true; showingConnection = false }
                                    .disabled(disconnecting).accessibilityIdentifier("workroomScanOtherQR")
                            } footer: {
                                Text("앱의 QR 스캐너를 엽니다. 다른 데이터 연결의 QR이나 작업 공간 안 스캐너가 읽지 못한 QR을 찍을 때 씁니다. 이 작업 공간의 로그인·기기 연결 정보는 지우지 않고, 스캔을 취소하면 이 작업 공간으로 돌아옵니다.")
                            }
                            Section {
                                Button("이 앱의 연결 정보 지우기", role: .destructive) { confirmingDisconnect = true }
                                    .disabled(disconnecting).accessibilityIdentifier("workroomDisconnect")
                            } footer: {
                                Text("다시 로그인하거나 QR로 연결해야 할 수 있습니다. 컴퓨터에서 실행 중인 AI 작업은 중지하지 않습니다.")
                            }
                        }
                    }
                    .navigationTitle(savedWorkspacesOnly ? "다른 작업 공간" : "연결 설정").navigationBarTitleDisplayMode(.inline)
                    .toolbar { Button("완료") { showingConnection = false }.disabled(disconnecting).accessibilityIdentifier("workroomConnectionDone") }
                    .alert("이 앱의 연결 정보를 지울까요?", isPresented: $confirmingDisconnect) {
                        Button("연결 정보 지우기", role: .destructive) {
                            disconnecting = true
                            Task { await session.disconnect(); showingConnection = false; onDone() }
                        }.accessibilityIdentifier("workroomForgetConfirm")
                        Button("취소", role: .cancel) {}.accessibilityIdentifier("workroomForgetCancel")
                    } message: {
                        Text("현재 작업 공간의 로그인·기기 연결 정보가 이 앱에서 삭제되고, 연결된 Mac에도 연결 해제를 알립니다. 일반적인 화면 닫기에는 필요하지 않습니다.")
                    }
                }
                .task { alternativeWorkspaces = await LANWorkroomSession.alternativeWorkspaces(to: session.workspace) }
                .presentationDetents([.medium, .large]).interactiveDismissDisabled(disconnecting)
            }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active { session.foreground() }
                if phase == .background {
                    // A WebKit visibility change also occurs around native media
                    // permission UI. Use the real SwiftUI lifecycle to stop audio
                    // only when the app actually moves to the background.
                    session.webView?.evaluateJavaScript(
                        "window.dispatchEvent(new Event('agentstoz:native-background'))",
                        completionHandler: nil
                    )
                    try? AVAudioSession.sharedInstance().setActive(
                        false,
                        options: [.notifyOthersOnDeactivation]
                    )
                    session.end(.background)
                }
            }

    }

    private var canPresentScreens: Bool {
        scenePhase == .active && session.ended == nil && !session.loading && directScreen == nil && !showingScreens
            && !showingConnection && !showingFleetAsk && !showingRemoteWork && !showingPhoneBrowser && !showingMacBrowser
            && phoneInvite.wrappedValue == nil && screenInvite.wrappedValue == nil
    }

    private var waitingViewerStep: ScreenViewerHandoff.Step? {
        guard let waiting = waitingViewer, waiting.workspace == session.id, session.screenViewerRequest == waiting.request else { return nil }
        return ScreenViewerDirectory(registered: ScreenMacStore.load(), community: screenCommunity).lookup(waiting.request.fingerprint).step
    }

    private func cancelWaitingViewer() {
        if let waiting = waitingViewer, waiting.workspace == session.id { session.clearScreenViewerRequest(waiting.request.id) }
        waitingViewer = nil
    }

    private func presentViewer(_ request: ScreenViewerHandoff.Request, expired: Bool = false) {
        guard session.screenViewerRequest == request else { return }
        guard canPresentScreens else {
            session.clearScreenViewerRequest(request.id)
            return
        }
        let lookup = ScreenViewerDirectory(registered: ScreenMacStore.load(), community: screenCommunity).lookup(request.fingerprint)
        let presentation = ScreenViewerHandoff.presentation(for: lookup.step, request: request, expired: expired)
        if presentation == .wait {
            waitingViewer = WaitingViewer(workspace: session.id, request: request)
            return
        }
        session.clearScreenViewerRequest(request.id)
        waitingViewer = nil
        if let destination = lookup.destination {
            directScreen = destination
            return
        }
        let timedOut = expired && lookup.step == .wait
        if timedOut { screenRejection = "Mac 목록을 확인하는 데 시간이 걸립니다. 연결할 Mac을 선택하세요." }
        showScreenPicker(fingerprint: timedOut ? nil : request.fingerprint)
    }

    private func showScreenPicker(fingerprint: String?) {
        initialScreenFingerprint = fingerprint
        showingScreens = true
    }

    private func screenDisplayMac(_ mac: SavedScreenMac) -> SavedScreenMac {
        var copy = mac
        copy.macName = ScreenMacDisplayNames.displayName(json: screenDisplayNames, id: mac.id, fallback: mac.macName)
        return copy
    }

    private func receiveScreenInvite(_ text: String?) {
        guard let text, directScreen == nil else { return }
        screenInvite.wrappedValue = nil
        do {
            let invite = try RegistrationInvite(deviceRegistrationText: text)
            if showingScreens, let current = screenRegistration, current.code.id == invite.code.id || screenRegistrationBusy { return }
            screenRegistration = invite; screenRejection = nil
        } catch {
            // A bad QR does not close a registration on screen; the list shows why when no registration is up.
            if showingScreens, screenRegistration != nil { return }
            screenRejection = ScreenMacsSection.rejection(for: error)
        }
        if showingConnection { screensAfterSheet = true; showingConnection = false } else { showingScreens = true }
    }
}
