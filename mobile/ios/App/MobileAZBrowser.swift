import AgentsToZCore
import Combine
import SwiftUI
import WebKit

/// One volatile phone-browser session per app scene, separate from Mac continuation sheets.
@MainActor
final class MobileAZBrowserSession {
    fileprivate lazy var tabs = PhoneBrowserTabs(keepsHistory: true)
    fileprivate lazy var library = PhoneBrowserLibrary(storage: .standard)
}

@MainActor
private final class PhoneBrowserLibrary: ObservableObject {
    private static let key = "agentstoz.az-browser.library.v1"
    private let storage: UserDefaults?
    @Published private(set) var entries: [AZBrowserBookmark]

    init(storage: UserDefaults?) {
        self.storage = storage
        entries = AZBrowserBookmark.read(storage?.data(forKey: Self.key))
    }

    func toggle(_ entry: AZBrowserBookmark) {
        if entries.contains(where: { $0.id == entry.id }) { entries.removeAll { $0.id == entry.id } }
        else if entries.count < AZBrowserBookmark.maximum { entries.insert(entry, at: 0) }
        if let data = try? JSONEncoder().encode(entries) { storage?.set(data, forKey: Self.key) }
    }
}

@MainActor
private final class PhoneBrowserTabs: ObservableObject {
    // Provisional bound on retained WebKit views until the memory and switching budgets are measured.
    static let maximum = 4

    struct Selection {
        var tabs: [PhoneBrowserTab]
        var active: PhoneBrowserTab
    }

    let keepsHistory: Bool
    @Published private(set) var selection: Selection

    init(initialURL: URL? = nil, keepsHistory: Bool = false) {
        self.keepsHistory = keepsHistory
        let tab = PhoneBrowserTab(initialURL: initialURL, keepsHistory: keepsHistory)
        selection = Selection(tabs: [tab], active: tab)
    }

    var canAdd: Bool { keepsHistory && selection.tabs.count < Self.maximum }

    func add() {
        guard canAdd else { return }
        let tab = PhoneBrowserTab(initialURL: nil, keepsHistory: true)
        selection = Selection(tabs: selection.tabs + [tab], active: tab)
    }

    func select(_ tab: PhoneBrowserTab) {
        guard selection.active !== tab, selection.tabs.contains(where: { $0 === tab }) else { return }
        selection.active = tab
    }

    func close(_ tab: PhoneBrowserTab) {
        guard keepsHistory, let index = selection.tabs.firstIndex(where: { $0 === tab }) else { return }
        var remaining = selection.tabs
        remaining.remove(at: index)
        if remaining.isEmpty { remaining.append(PhoneBrowserTab(initialURL: nil, keepsHistory: true)) }
        let active = selection.active === tab ? remaining[min(index, remaining.count - 1)] : selection.active
        selection = Selection(tabs: remaining, active: active)
    }
}

/// A page dialog's one answer. WebKit raises when a dialog's completion handler is never called, so whatever takes the
/// dialog away (a button, the tab leaving the screen, the page's process ending) answers it, and only once.
@MainActor
private final class PhoneBrowserDialogAnswer {
    private var reply: ((String?) -> Void)?
    init(_ reply: @escaping (String?) -> Void) { self.reply = reply }
    func finish(_ value: String?) {
        let reply = self.reply
        self.reply = nil
        reply?(value)
    }
}

/// A phone-owned tab. The privileged workroom WebView and its message handlers never load these pages.
@MainActor
private final class PhoneBrowserTab: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate {
    private enum PageDialog { case alert, confirm, prompt }
    private static let dialogTextLimit = 8_000
    /// From this many dialogs in one document on, each offers to stop that page's dialogs (a page that asks in a loop).
    private static let dialogsBeforeMuteOffer = 2

    let id = UUID()
    let view: WKWebView
    private let initialAddress: String
    private let keepsHistory: Bool
    private var mediaSuspended = false
    private var pendingAddressNavigation: (navigation: WKNavigation, address: URL)?
    private var stoppedAddressNavigation: WKNavigation?
    private var pageDialog: (controller: UIAlertController, answer: PhoneBrowserDialogAnswer)?
    private var pageDialogCount = 0
    private var pageDialogsMuted = false
    @Published var location: URL?
    @Published private(set) var title: String?
    @Published var canGoBack = false
    @Published var canGoForward = false
    @Published var loading = false
    @Published var notice: String?
    @Published private(set) var retryAddress: URL?

    init(initialURL: URL?, keepsHistory: Bool = false) {
        let configuration = WKWebViewConfiguration()
        // Each tab owns a fresh ephemeral store, even for tabs on the same origin.
        configuration.websiteDataStore = .nonPersistent()
        if keepsHistory { configuration.preferences.inactiveSchedulingPolicy = .suspend }
        self.keepsHistory = keepsHistory
        initialAddress = initialURL?.absoluteString ?? ""
        view = WKWebView(frame: .zero, configuration: configuration)
        super.init()
        if keepsHistory { view.accessibilityIdentifier = "azBrowserMountedWebView" }
        view.navigationDelegate = self
        // WKWebView has none of Safari's alert/confirm/prompt UI and no popup window of its own (see the delegates below).
        view.uiDelegate = self
        view.allowsBackForwardNavigationGestures = true
        view.publisher(for: \.url).assign(to: &$location)
        view.publisher(for: \.canGoBack).assign(to: &$canGoBack)
        view.publisher(for: \.canGoForward).assign(to: &$canGoForward)
        view.publisher(for: \.isLoading).assign(to: &$loading)
        if let initialURL { open(initialURL) }
    }

    var address: String { retryAddress?.absoluteString ?? location?.absoluteString ?? initialAddress }

    func attach(to container: UIView) {
        if let previous = view.superview, previous !== container { detach(from: previous) }
        view.frame = container.bounds
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        container.addSubview(view)
        if mediaSuspended {
            mediaSuspended = false
            view.setAllMediaPlaybackSuspended(false, completionHandler: nil)
        }
    }

    func detach(from container: UIView) {
        // A late teardown from an old sheet cannot stop a tab already moved to a new one.
        guard view.superview === container else { return }
        // A dialog cannot outlive the screen its page was on: answered as cancelled.
        closePageDialog()
        let pausedAddress = keepsHistory && view.isLoading ? pendingAddressNavigation?.address : nil
        stopLoading()
        if let pausedAddress {
            retryAddress = pausedAddress
            notice = "다른 화면으로 이동해 주소 열기를 멈췄습니다."
        }
        if keepsHistory {
            view.pauseAllMediaPlayback(completionHandler: nil)
            view.setAllMediaPlaybackSuspended(true, completionHandler: nil)
            mediaSuspended = true
            view.closeAllMediaPresentations(completionHandler: nil)
            view.setCameraCaptureState(.none, completionHandler: nil)
            view.setMicrophoneCaptureState(.none, completionHandler: nil)
        }
        view.removeFromSuperview()
    }

    func stopLoading() {
        if let pendingAddressNavigation {
            stoppedAddressNavigation = pendingAddressNavigation.navigation
            self.pendingAddressNavigation = nil
        }
        view.stopLoading()
    }

    func open(_ input: String) {
        guard let url = AZBrowserNavigation.address(input) else {
            pendingAddressNavigation = nil
            retryAddress = nil
            notice = "사용자 이름이나 암호가 없는 HTTPS 주소를 입력하세요."
            return
        }
        open(url)
    }

    @discardableResult
    func open(_ url: URL) -> Bool {
        guard AZBrowserNavigation.permits(url) else { return false }
        retryAddress = nil
        notice = nil
        pendingAddressNavigation = view.load(URLRequest(url: url)).map { ($0, url) }
        return true
    }

    func retryFailedAddress() {
        if let retryAddress { open(retryAddress) }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, AZBrowserNavigation.permits(url) else {
            if action.targetFrame?.isMainFrame != false { notice = "이 주소는 AZ 브라우저에서 열 수 없습니다." }
            decisionHandler(.cancel)
            return
        }
        if action.targetFrame == nil {
            decisionHandler(.cancel)
            if action.navigationType == .linkActivated { webView.load(action.request) }
        } else {
            decisionHandler(.allow)
        }
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        guard !wasStopped(navigation) else { return }
        retryAddress = nil
        notice = nil
    }
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        // A new document starts with its dialogs allowed again, whichever navigation brought it.
        pageDialogCount = 0
        pageDialogsMuted = false
        guard !wasStopped(navigation) else { return }
        clearPendingAddressNavigation(navigation)
        title = nil
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !wasStopped(navigation) else { return }
        clearPendingAddressNavigation(navigation)
        if let text = webView.title?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty {
            title = String(text.prefix(80))
        }
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard !wasStopped(navigation) else { return }
        let request = pendingAddressNavigation
        // A late failure must not replace a newer address submission.
        if let request, request.navigation !== navigation { return }
        pendingAddressNavigation = nil
        guard !Self.isCancelled(error) else { return }
        retryAddress = request?.address
        show(error)
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        guard !wasStopped(navigation) else { return }
        clearPendingAddressNavigation(navigation)
        show(error)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        closePageDialog()
        notice = "페이지가 중단됐습니다. 새로고침하세요."
    }

    // MARK: page dialogs and popups (WKUIDelegate)
    //
    // Without a UI delegate WebKit answers for the person: `confirm()` false, `prompt()` null, `alert()` nothing, and
    // `window.open()` no window, all without a word. A page's 「삭제」, 「로그아웃」 or 「… 계정으로 로그인」 button then did nothing.
    // Each dialog names the site that asked (never the app), one at a time, only while this tab is on screen.

    private func presentPageDialog(_ kind: PageDialog, message: String, defaultText: String? = nil, frame: WKFrameInfo,
                                   completion: @escaping (String?) -> Void) {
        let answer = PhoneBrowserDialogAnswer(completion)
        // A dialog whose alert went with its screen was never answered: answer it before deciding about this one.
        if let stale = pageDialog, stale.controller.presentingViewController == nil, !stale.controller.isBeingPresented {
            pageDialog = nil
            stale.answer.finish(nil)
        }
        let site = frame.securityOrigin.host
        guard !pageDialogsMuted, pageDialog == nil, !site.isEmpty, let root = view.window?.rootViewController else {
            return answer.finish(nil)
        }
        var presenter = root
        while let next = presenter.presentedViewController { presenter = next }
        guard !(presenter is UIAlertController), !presenter.isBeingDismissed else { return answer.finish(nil) }
        pageDialogCount += 1
        let alert = UIAlertController(title: "\(site) 페이지의 메시지", message: String(message.prefix(Self.dialogTextLimit)),
                                      preferredStyle: .alert)
        if kind == .prompt {
            alert.addTextField { field in
                field.text = String((defaultText ?? "").prefix(Self.dialogTextLimit))
                field.accessibilityIdentifier = "azBrowserPageDialogInput"
                field.autocorrectionType = .no
                field.autocapitalizationType = .none
            }
        }
        // The actions hold the answer itself, so a tap answers even when the tab is gone by then.
        if kind != .alert {
            alert.addAction(UIAlertAction(title: "취소", style: .cancel) { [weak self, weak alert] _ in
                self?.forgetPageDialog(answer)
                Self.settle(answer, nil, after: alert)
            })
        }
        alert.addAction(UIAlertAction(title: "확인", style: .default) { [weak self, weak alert] _ in
            self?.forgetPageDialog(answer)
            Self.settle(answer, kind == .prompt ? alert?.textFields?.first?.text ?? "" : "", after: alert)
        })
        if pageDialogCount >= Self.dialogsBeforeMuteOffer {
            alert.addAction(UIAlertAction(title: "이 페이지의 대화상자 그만 보기", style: .destructive) { [weak self, weak alert] _ in
                self?.pageDialogsMuted = true
                self?.forgetPageDialog(answer)
                Self.settle(answer, nil, after: alert)
            })
        }
        alert.view.accessibilityIdentifier = "azBrowserPageDialog"
        pageDialog = (alert, answer)
        presenter.present(alert, animated: true)
    }

    private func forgetPageDialog(_ answer: PhoneBrowserDialogAnswer) {
        if pageDialog?.answer === answer { pageDialog = nil }
    }

    /// Answers once the alert has left the screen: a page that asks again at once (a confirm, then a prompt) must not find
    /// the last alert still in its way, or its next dialog would be answered as cancelled. The answer never waits on that
    /// alone: it is given shortly after in any case, and only once.
    private static func settle(_ answer: PhoneBrowserDialogAnswer, _ value: String?, after alert: UIAlertController?) {
        guard let alert, alert.presentingViewController != nil else { return answer.finish(value) }
        alert.dismiss(animated: false) { answer.finish(value) }
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(600))
            answer.finish(value)
        }
    }

    /// Takes the open dialog away and answers it as cancelled.
    private func closePageDialog() {
        guard let open = pageDialog else { return }
        pageDialog = nil
        if open.controller.presentingViewController != nil { open.controller.dismiss(animated: false) }
        open.answer.finish(nil)
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor () -> Void) {
        presentPageDialog(.alert, message: message, frame: frame) { _ in completionHandler() }
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor (Bool) -> Void) {
        presentPageDialog(.confirm, message: message, frame: frame) { completionHandler($0 != nil) }
    }
    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor (String?) -> Void) {
        presentPageDialog(.prompt, message: prompt, defaultText: defaultText, frame: frame, completion: completionHandler)
    }

    /// Never a second web view: a popup the person's tap opened (`window.open`, 「… 계정으로 로그인」) loads in this tab, as a
    /// tapped new-window link does, and 「뒤로」 returns to the page that opened it. One that names no HTTPS page (an empty
    /// window the page meant to fill in later, another scheme) cannot open here, and the tab says so.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard webView === view else { return nil }
        if let url = navigationAction.request.url, AZBrowserNavigation.permits(url) {
            webView.load(navigationAction.request)
        } else {
            notice = "이 페이지가 새 창을 열려고 했지만, AZ 브라우저는 새 창을 열지 않아 열지 못했습니다."
        }
        return nil
    }

    private func wasStopped(_ navigation: WKNavigation?) -> Bool {
        if let stoppedAddressNavigation { return stoppedAddressNavigation === navigation }
        return false
    }
    private func clearPendingAddressNavigation(_ navigation: WKNavigation?) {
        if let pendingAddressNavigation, pendingAddressNavigation.navigation === navigation {
            self.pendingAddressNavigation = nil
        }
    }

    private func show(_ error: Error) {
        if !Self.isCancelled(error) { notice = error.localizedDescription }
    }

    private static func isCancelled(_ error: Error) -> Bool {
        let error = error as NSError
        return error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled
    }
}

private struct PhoneBrowserPage: UIViewRepresentable {
    let tab: PhoneBrowserTab

    @MainActor final class Coordinator {
        private(set) var attached: PhoneBrowserTab?

        func show(_ tab: PhoneBrowserTab, in container: UIView) {
            guard attached !== tab else { return }
            attached?.detach(from: container)
            tab.attach(to: container)
            attached = tab
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UIView {
        let container = UIView()
        context.coordinator.show(tab, in: container)
        return container
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        context.coordinator.show(tab, in: uiView)
    }

    static func dismantleUIView(_ uiView: UIView, coordinator: Coordinator) {
        coordinator.attached?.detach(from: uiView)
    }
}

struct MobileAZBrowser: View {
    static func present(_ isPresented: Binding<Bool>) {
        var opening = Transaction()
        opening.disablesAnimations = true
        withTransaction(opening) { isPresented.wrappedValue = true }
    }

    @StateObject private var tabs: PhoneBrowserTabs
    @StateObject private var library: PhoneBrowserLibrary
    private let openedFromWorkroom: Bool

    init(initialURL: URL? = nil) {
        _tabs = StateObject(wrappedValue: PhoneBrowserTabs(initialURL: initialURL))
        _library = StateObject(wrappedValue: PhoneBrowserLibrary(storage: nil))
        openedFromWorkroom = false
    }

    init(session: MobileAZBrowserSession, openedFromWorkroom: Bool = false) {
        _tabs = StateObject(wrappedValue: session.tabs)
        _library = StateObject(wrappedValue: session.library)
        self.openedFromWorkroom = openedFromWorkroom
    }

    var body: some View {
        PhoneBrowserSheet(tab: tabs.selection.active, tabs: tabs, library: library, openedFromWorkroom: openedFromWorkroom)
    }
}

private struct PhoneBrowserSheet: View {
    /// A bottom-bar label whose tap target is at least 44×44 pt (the HIG minimum), icon-only under `.labelStyle(.iconOnly)`.
    static func barLabel(_ title: String, _ systemImage: String) -> some View {
        Label(title, systemImage: systemImage).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
    }
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var tab: PhoneBrowserTab
    let tabs: PhoneBrowserTabs
    let library: PhoneBrowserLibrary
    let openedFromWorkroom: Bool
    @State private var showingTabs = false
    @State private var libraryPresentation: PhoneBrowserLibraryPresentation?

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                PhoneBrowserAddress(tab: tab, showingTabs: showingTabs, canSearch: tabs.keepsHistory) { tabs.selection.active === tab }
                    .id(tab.id)
                if let notice = tab.notice {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(notice).font(.footnote).accessibilityIdentifier("azBrowserNotice")
                        if tab.retryAddress != nil {
                            Button {
                                guard tabs.selection.active === tab else { return }
                                tab.retryFailedAddress()
                            } label: {
                                Text("다시 열기").frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                            }
                            .accessibilityIdentifier("azBrowserRetry")
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(6)
                }
                PhoneBrowserPage(tab: tab)
                // Each glyph gets its own 44 pt target: the bar's minHeight alone left 13×18 pt buttons (device lane 2026-12-21).
                HStack {
                    Button { tab.view.goBack() } label: { Self.barLabel("뒤로", "chevron.left") }.disabled(!tab.canGoBack)
                    Spacer()
                    Button { tab.view.goForward() } label: { Self.barLabel("앞으로", "chevron.right") }.disabled(!tab.canGoForward)
                    Spacer()
                    if tab.loading {
                        Button { tab.stopLoading() } label: { Self.barLabel("중지", "xmark") }
                    } else {
                        Button { tab.view.reload() } label: { Self.barLabel("새로고침", "arrow.clockwise") }.disabled(tab.location == nil)
                    }
                }.labelStyle(.iconOnly).padding(.horizontal, 24).frame(minHeight: 44)
            }
            .onChange(of: tab.notice) { _, notice in
                if let notice, tab.retryAddress != nil, !showingTabs {
                    AccessibilityNotification.Announcement("\(notice) 다시 열기 버튼을 사용할 수 있습니다.").post()
                }
            }
            .navigationTitle(tab.location?.host ?? "AZ 브라우저").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: tabs.keepsHistory ? .cancellationAction : .automatic) {
                    Button {
                        dismiss()
                    } label: {
                        Text(openedFromWorkroom ? "워크룸으로 돌아가기" : "닫기")
                            .frame(minWidth: 44, minHeight: 44)
                    }
                    .accessibilityIdentifier("azBrowserClose")
                }
                if tabs.keepsHistory {
                    ToolbarItem(placement: .primaryAction) {
                        Button {
                            showingTabs = true
                        } label: {
                            Label("탭 \(tabs.selection.tabs.count)개", systemImage: "square.on.square")
                                .labelStyle(.iconOnly)
                                .frame(minWidth: 44, minHeight: 44)
                        }
                        .accessibilityIdentifier("azBrowserTabs")
                    }
                    ToolbarItem(placement: .primaryAction) {
                        Button {
                            let candidate = tab.location.flatMap { AZBrowserBookmark(url: $0, title: tab.title) }
                            libraryPresentation = PhoneBrowserLibraryPresentation(candidate: candidate, site: tab.location)
                        } label: {
                            Label("보관함", systemImage: "bookmark").labelStyle(.iconOnly).frame(minWidth: 44, minHeight: 44)
                        }
                        .accessibilityIdentifier("azBrowserLibrary")
                    }
                }
            }
            .sheet(isPresented: $showingTabs) { PhoneBrowserTabPicker(tabs: tabs) }
            .sheet(item: $libraryPresentation) { presentation in
                PhoneBrowserLibrarySheet(library: library, candidate: presentation.candidate, site: presentation.site) { url in
                    guard tabs.selection.active === tab else { return }
                    libraryPresentation = nil
                    tab.open(url)
                }
            }
        }
    }
}

private struct PhoneBrowserLibraryPresentation: Identifiable {
    let id = UUID()
    let candidate: AZBrowserBookmark?
    let site: URL?
}

private struct PhoneBrowserLibrarySheet: View {
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var library: PhoneBrowserLibrary
    let candidate: AZBrowserBookmark?
    let site: URL?
    let open: (URL) -> Void
    @State private var query = ""

    var body: some View {
        NavigationStack {
            List {
                Section {
                    NavigationLink {
                        PhoneBrowserLoginLibrary(currentSite: site, open: open)
                    } label: {
                        Label("저장한 로그인", systemImage: "lock")
                    }.accessibilityIdentifier("azBrowserLoginLibrary")
                }
                if let candidate {
                    let saved = library.entries.contains(where: { $0.id == candidate.id })
                    Button(saved ? "현재 페이지 보관 해제" : "현재 페이지 저장") { library.toggle(candidate) }
                        .disabled(!saved && library.entries.count >= AZBrowserBookmark.maximum)
                        .accessibilityIdentifier("azBrowserSavePage")
                }
                let filter = query.trimmingCharacters(in: .whitespacesAndNewlines)
                let rows = library.entries.filter { filter.isEmpty || $0.title.localizedCaseInsensitiveContains(filter)
                    || $0.url.absoluteString.localizedCaseInsensitiveContains(filter) }
                Section("저장한 페이지") {
                    if rows.isEmpty { Text(filter.isEmpty ? "저장한 페이지가 없습니다." : "검색 결과가 없습니다.") }
                    ForEach(rows) { entry in
                        Button { open(entry.url) } label: {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(entry.title)
                                Text(entry.url.host ?? entry.url.absoluteString).font(.caption).foregroundStyle(.secondary)
                            }.frame(minHeight: 44, alignment: .leading)
                        }
                        .swipeActions { Button("삭제", role: .destructive) { library.toggle(entry) } }
                    }
                }
            }
            .searchable(text: $query, prompt: "저장한 페이지 검색")
            .navigationTitle("보관함").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("닫기") { dismiss() } } }
        }
    }
}

private struct PhoneBrowserAddress: View {
    @Environment(\.dynamicTypeSize) private var dynamicType
    @ObservedObject var tab: PhoneBrowserTab
    let showingTabs: Bool
    let canSearch: Bool
    let isCurrent: () -> Bool
    @FocusState private var editing: Bool
    @State private var address: String
    @State private var showingSearch = false

    init(tab: PhoneBrowserTab, showingTabs: Bool, canSearch: Bool, isCurrent: @escaping () -> Bool) {
        self.tab = tab
        self.showingTabs = showingTabs
        self.canSearch = canSearch
        self.isCurrent = isCurrent
        _address = State(initialValue: tab.address)
    }

    var body: some View {
        let layout = dynamicType.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .trailing, spacing: 4))
            : AnyLayout(HStackLayout(spacing: 8))
        layout {
            TextField("HTTPS 주소", text: $address)
                .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                .textFieldStyle(.roundedBorder).submitLabel(.go).focused($editing)
                .frame(minHeight: 44)
                .onSubmit(navigate).accessibilityIdentifier("azBrowserAddress")
            Button(action: navigate) {
                Text("열기").frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
            }
            .disabled(address.isEmpty)
            if canSearch {
                Button {
                    guard isCurrent() else { return }
                    editing = false
                    showingSearch = true
                } label: {
                    Text("웹 검색").frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                .accessibilityIdentifier("azBrowserSearchOpen")
            }
        }
        .padding(.horizontal)
        .padding(.vertical, 4)
        .onChange(of: tab.location) { _, url in
            if !editing, tab.retryAddress == nil, let url { address = url.absoluteString }
        }
        .onChange(of: tab.retryAddress) { _, url in
            if !editing, let url { address = url.absoluteString }
        }
        .onChange(of: showingTabs) { _, shown in
            if shown { editing = false }
        }
        .sheet(isPresented: $showingSearch) {
            PhoneBrowserSearch { url in isCurrent() && tab.open(url) }
        }
    }

    private func navigate() {
        guard isCurrent() else { return }
        editing = false
        tab.open(address)
    }
}

private struct PhoneBrowserSearch: View {
    @Environment(\.dismiss) private var dismiss
    @FocusState private var editing: Bool
    @State private var query = ""
    @State private var invalid = false
    @State private var submitted = false
    let open: (URL) -> Bool

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text("제출한 검색어를 Google로 보냅니다.").foregroundStyle(.secondary)
                    TextField("검색어", text: $query)
                        .textFieldStyle(.roundedBorder)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .submitLabel(.search).focused($editing).frame(minHeight: 44)
                        .accessibilityIdentifier("azBrowserSearchQuery")
                        .onSubmit(search)
                        .onChange(of: query) { _, _ in invalid = false }
                    if invalid {
                        Text("검색어를 입력하세요. 웹 주소는 HTTPS 주소 칸에서 열 수 있습니다.")
                            .foregroundStyle(.secondary).accessibilityIdentifier("azBrowserSearchNotice")
                    }
                    Button(action: search) {
                        Text("Google로 검색").frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || submitted)
                    .accessibilityIdentifier("azBrowserSearchSubmit")
                }
                .padding()
            }
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle("웹 검색").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button {
                        dismiss()
                    } label: {
                        Text("닫기").frame(minWidth: 44, minHeight: 44)
                    }
                    .accessibilityIdentifier("azBrowserSearchClose")
                }
            }
            .onAppear { editing = true }
        }
    }

    private func search() {
        guard !submitted else { return }
        guard let url = AZBrowserNavigation.googleSearch(query) else { invalid = true; return }
        submitted = true
        if open(url) { dismiss() } else { submitted = false }
    }
}

private struct PhoneBrowserTabPicker: View {
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var tabs: PhoneBrowserTabs

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(Array(tabs.selection.tabs.enumerated()), id: \.element.id) { index, tab in
                        PhoneBrowserTabRow(tab: tab, position: index + 1, selected: tab === tabs.selection.active) {
                            tabs.select(tab)
                            dismiss()
                        } close: {
                            tabs.close(tab)
                        }
                    }
                    Button {
                        tabs.add()
                        dismiss()
                    } label: {
                        Label("새 탭", systemImage: "plus").frame(minHeight: 44)
                    }
                    .disabled(!tabs.canAdd)
                    .accessibilityIdentifier("azBrowserNewTab")
                } footer: {
                    if !tabs.canAdd { Text("탭은 최대 \(PhoneBrowserTabs.maximum)개까지 열 수 있습니다.") }
                }
            }
            .navigationTitle("비공개 탭")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("닫기") { dismiss() }.accessibilityIdentifier("azBrowserCloseTabPicker")
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

private struct PhoneBrowserTabRow: View {
    @ObservedObject var tab: PhoneBrowserTab
    let position: Int
    let selected: Bool
    let select: () -> Void
    let close: () -> Void

    var body: some View {
        HStack {
            Button(action: select) {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(tab.title ?? tab.location?.host ?? tab.retryAddress?.host ?? "빈 탭").lineLimit(1)
                        if tab.title != nil, let host = tab.location?.host {
                            Text(host).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    Spacer()
                    if selected { Image(systemName: "checkmark").accessibilityHidden(true) }
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .accessibilityValue("\(position)번째 탭")
            .accessibilityAddTraits(selected ? .isSelected : [])
            .accessibilityIdentifier("azBrowserSelectTab-\(position)")
            Button(action: close) {
                Image(systemName: "xmark").frame(minWidth: 44, minHeight: 44)
            }
            .accessibilityLabel("\(position)번째 탭 닫기")
            .accessibilityIdentifier("azBrowserCloseTab-\(position)")
        }
        .buttonStyle(.borderless)
    }
}
