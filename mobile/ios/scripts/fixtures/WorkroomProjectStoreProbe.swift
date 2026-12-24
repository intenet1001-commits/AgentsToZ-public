import AppKit
import WebKit

private struct Failed: Error { let step: String }

@MainActor private func require(_ check: Bool, _ step: String) throws {
    if !check { throw Failed(step: step) }
}

@MainActor private final class FixtureScheme: NSObject, WKURLSchemeHandler {
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let html = Data("<!doctype html><title>Store probe</title>".utf8)
        task.didReceive(URLResponse(url: task.request.url!, mimeType: "text/html",
                                    expectedContentLength: html.count, textEncodingName: "utf-8"))
        task.didReceive(html)
        task.didFinish()
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

@MainActor private final class FixturePage: NSObject, WKNavigationDelegate {
    let web: WKWebView
    var navigation: CheckedContinuation<Void, Error>?

    init(store: WKWebsiteDataStore) {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = store
        config.setURLSchemeHandler(FixtureScheme(), forURLScheme: BundledPortalConfig.scheme)
        web = WKWebView(frame: .zero, configuration: config)
        super.init()
        web.navigationDelegate = self
    }

    func load() async throws {
        try await withCheckedThrowingContinuation { continuation in
            navigation = continuation
            web.load(URLRequest(url: URL(string: BundledPortalConfig.pageOrigin + "/remote/")!))
        }
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        self.navigation?.resume(); self.navigation = nil
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        self.navigation?.resume(throwing: error); self.navigation = nil
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        self.navigation?.resume(throwing: error); self.navigation = nil
    }

    /// Match the actual app's custom scheme, localStorage sign-in and IndexedDB relay store.
    func marker(writing value: String? = nil) async throws -> String? {
        let result = try await web.callAsyncJavaScript("""
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('workroom-test', 1);
                req.onupgradeneeded = () => req.result.createObjectStore('vault');
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
            try {
                if (marker !== null) {
                    localStorage.setItem('login', marker);
                    await new Promise((resolve, reject) => {
                        const tx = db.transaction('vault', 'readwrite');
                        tx.objectStore('vault').put(marker, 'session');
                        tx.oncomplete = resolve;
                        tx.onerror = () => reject(tx.error);
                    });
                }
                const session = await new Promise((resolve, reject) => {
                    const req = db.transaction('vault').objectStore('vault').get('session');
                    req.onsuccess = () => resolve(req.result ?? null);
                    req.onerror = () => reject(req.error);
                });
                const login = localStorage.getItem('login');
                if (login !== session) throw new Error('localStorage/IndexedDB disagree');
                return session;
            } finally { db.close(); }
            """, arguments: ["marker": value as Any? ?? NSNull()], in: nil, contentWorld: .page)
        return result as? String
    }
}

@MainActor private func writeMarker(_ marker: String, id: UUID) async throws {
    let page = FixturePage(store: WKWebsiteDataStore(forIdentifier: id))
    try await page.load()
    try require(try await page.marker(writing: marker) == marker, "WebKit did not store the test marker")
}

@MainActor private func markerIn(_ store: WKWebsiteDataStore) async throws -> String? {
    let page = FixturePage(store: store)
    try await page.load()
    return try await page.marker()
}

@main private struct WorkroomProjectStoreProbe {
    static func payload(_ value: [String: Any]) throws -> String {
        try JSONSerialization.data(withJSONObject: value).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    // A fresh process for each phase; no access to user/default project stores.
    @MainActor static func checkColdLaunch(_ args: [String]) async throws {
        guard args[1].hasPrefix("qa.workroom-wipe."), let id = UUID(uuidString: args[2]),
              let prefs = UserDefaults(suiteName: args[1]) else { throw Failed(step: "Invalid QA suite") }
        if args[0].hasPrefix("backlog-") {
            try await WipeDeadlineProbe.backlog(prepare: args[0] == "backlog-prepare", suite: args[1], prefs: prefs)
            return
        }
        if args[0] == "prepare" || args[0] == "legacy-prepare" {
            try await writeMarker("before cold launch", id: id)
            // Simulate termination after the user's decision and before the background job starts.
            if args[0] == "legacy-prepare" {
                prefs.set([id.uuidString], forKey: WorkroomStoreWipe.pendingKey)
            } else {
                try require(WorkroomStoreWipe.retire(id, for: id, defaults: prefs), "Retirement not recorded")
            }
            try require(prefs.synchronize(), "Fixture defaults did not persist")
        } else {
            defer { prefs.removePersistentDomain(forName: args[1]); _ = prefs.synchronize() }
            try require(WorkroomStoreWipe.isPending(id, defaults: prefs), "Cold launch forgot retirement")
            if args[0] == "legacy-recover" {
                try require(!WorkroomStoreWipe.openStore(id, defaults: prefs).isPersistent, "Old pending store reopened before migration")
            }
            WorkroomStoreWipe.purgePending(defaults: prefs)
            let current = WorkroomStoreWipe.currentIdentifier(for: id, defaults: prefs)
            try require(current != id, "Cold launch reused retired store")
            let job = WorkroomStoreWipe.startRemoval(id, defaults: prefs)
            await job.wait(upTo: .seconds(20))
            try require(job.removed && !WorkroomStoreWipe.isPending(id, defaults: prefs), "Cold cleanup incomplete")
            try require(WorkroomStoreWipe.currentIdentifier(for: id, defaults: prefs) == current, "Cold cleanup replaced new store")
            print("PASS \(args[0]) cold process restart preserved retirement and cleaned only the retired UUID")
        }
    }

    @MainActor static func main() async throws {
        _ = NSApplication.shared
        if CommandLine.arguments.count == 4 {
            try await checkColdLaunch(Array(CommandLine.arguments.dropFirst()))
            return
        }
        let engineConfiguration = WKWebViewConfiguration()
        engineConfiguration.websiteDataStore = .nonPersistent()
        let engine = WKWebView(frame: .zero, configuration: engineConfiguration)
        defer { withExtendedLifetime(engine) {} }
        let suite = "qa.workroom-store." + UUID().uuidString.lowercased()
        let prefs = UserDefaults(suiteName: suite)!
        defer { prefs.removePersistentDomain(forName: suite); _ = prefs.synchronize() }
        let saved = WorkroomSavedWorkspaces(store: prefs)
        let portal = "https://" + UUID().uuidString.lowercased() + ".example.invalid"
        let db = "https://a.example.invalid"
        let key = "sb_publishable_first_key_for_probe"
        let other = "sb_publishable_rotated_key_for_probe"
        let connect = try PhoneConnectLink(link: PhoneConnectLink.prefix + payload([
            "v": 1, "portal": portal, "supabaseUrl": db, "anonKey": key, "hostName": "QA"
        ]))
        let link = SavedWorkspace.bundled(connect.bundledPortal!)
        let scan = try InternetWorkroomAddress(scanned: portal + "/remote/#pair=" + payload([
            "supabase": ["url": db, "anonKey": other]
        ]))
        let qr = SavedWorkspace.bundled(scan.bundledPortal!)
        let secondConfig = BundledPortalConfig(portalOrigin: portal, supabaseUrl: "https://b.example.invalid", supabaseAnonKey: key)!
        let second = SavedWorkspace.bundled(secondConfig)
        let a = link.webDataStoreIdentifier, b = second.webDataStoreIdentifier
        try require(a == qr.webDataStoreIdentifier && a != b, "Link, QR and key rotation must address exactly one data project")
        let web = SavedWorkspace.web(origin: "https://portal.example.com")
        let lan = SavedWorkspace.lan(origin: "http://192.168.1.2:43123")
        try require(web.webDataStoreIdentifier.uuidString == "3CEFC7AB-D4D6-E203-5170-8E4BCA5FC18D" && lan.webDataStoreIdentifier.uuidString == "C463C644-5086-E046-8254-978C1E48A0F4", "Web or LAN historical identifier changed")
        let freshName = suite + ".fresh"
        let fresh = UserDefaults(suiteName: freshName)!
        defer { fresh.removePersistentDomain(forName: freshName); _ = fresh.synchronize() }
        let freshSaved = WorkroomSavedWorkspaces(store: fresh)
        try require(freshSaved.previousBundledStoreForNotice(opening: link) == nil, "New install prompted to reconnect")
        freshSaved.commit(link)
        try require(freshSaved.previousBundledStoreForNotice(opening: qr) == nil, "Fresh install became an upgrade on second launch")
        // Seed exactly the old released saved-config format: it proves the last selection only.
        prefs.set(try JSONEncoder().encode(connect.bundledPortal!), forKey: WorkroomSavedWorkspaces.bundledKey)
        try require(saved.previousBundledStoreForNotice(opening: second) == nil, "Different first QR exposed old project")
        saved.commit(second)
        guard let legacy = WorkroomSavedWorkspaces(store: prefs).previousBundledStoreForNotice(opening: qr) else { throw Failed(step: "Old rotated-key config missed") }
        try require(legacy != a && legacy != b && saved.previousBundledStoreForNotice(opening: second) == nil, "Unrelated project inherited legacy candidate")
        let ids = [a, b, legacy]
        let existing = await WKWebsiteDataStore.allDataStoreIdentifiers
        try require(ids.allSatisfy { !existing.contains($0) }, "Unexpected fixture store already exists")
        do {
            try require(!(await WorkroomStoreWipe.hasPreviousStore(legacy, for: a, defaults: prefs)), "Absent legacy store prompted")
            try require(!(await WKWebsiteDataStore.allDataStoreIdentifiers.contains(legacy)), "Existence probe created legacy store")
            try await writeMarker("legacy", id: legacy)
            try require(await WorkroomStoreWipe.hasPreviousStore(legacy, for: a, defaults: prefs), "Existing legacy store missed")
            try require(try await markerIn(WorkroomStoreWipe.openStore(a, defaults: prefs)) == nil, "Legacy content assigned to first project")
            try await writeMarker("alpha", id: a)
            try require(try await markerIn(WorkroomStoreWipe.openStore(b, defaults: prefs)) == nil, "Second project saw first project's marker")
            try await writeMarker("beta", id: b)
            saved.commit(qr)
            let returned = saved.resumeTarget!.webDataStoreIdentifier
            try require(returned == a, "Saved pointer did not retain project identity")
            try require(try await markerIn(WorkroomStoreWipe.openStore(returned, defaults: prefs)) == "alpha", "QR/resume failed to reopen same project")
            try require(saved.finishPreviousStoreCheck(for: qr), "Could not finish first project's legacy check")
            try require(!saved.finishPreviousStoreCheck(for: link), "Two live pages both claimed the upgrade notice")
            try require(saved.previousBundledStoreForNotice(opening: link) == nil, "Reconnect prompt repeated on rotated key")
            // The newest project pointer and its data survive the older session's clear.
            saved.commit(second)
            saved.forget(link)
            try require(saved.resumeTarget == second, "Clearing first project deleted second pointer")
            try require(await WorkroomStoreWipe.clearLive(WorkroomStoreWipe.openStore(a, defaults: prefs)) == 0, "Live erase failed")
            try require(await WorkroomStoreWipe.remove(a), "Named data store not removed")
            try require(try await markerIn(WorkroomStoreWipe.openStore(b, defaults: prefs)) == "beta", "Wipe affected second project's session")
            try require(try await markerIn(WKWebsiteDataStore(forIdentifier: legacy)) == "legacy", "Wipe erased unowned legacy evidence")
            saved.commit(qr)
            saved.forget(link)
            try require(saved.resumeTarget == nil, "Rotated public key left a saved pointer after erase")
            try await WipeDeadlineProbe.check(in: prefs, other: b)
            prefs.set([b.uuidString], forKey: WorkroomStoreWipe.pendingKey)
            try require(!WorkroomStoreWipe.openStore(b, defaults: prefs).isPersistent, "Pending wipe revived project data")
            try require(!(await WorkroomStoreWipe.hasPreviousStore(legacy, for: b, defaults: prefs)), "Pending project prompted")
            prefs.set([b.uuidString, legacy.uuidString], forKey: WorkroomStoreWipe.pendingKey)
            try require(!(await WorkroomStoreWipe.hasPreviousStore(legacy, for: a, defaults: prefs)), "Pending legacy store prompted")
        } catch {
            for id in ids { _ = await WorkroomStoreWipe.remove(id) }
            throw error
        }
        for id in ids where await WKWebsiteDataStore.allDataStoreIdentifiers.contains(id) {
            try require(await WorkroomStoreWipe.remove(id), "Fixture cleanup failed")
        }
        print("PASS real WebKit project isolation, link/QR/key rotation, resume, scoped wipe, legacy preservation and skipped adoption")
    }
}

@MainActor private enum WipeDeadlineProbe {
    /// An actual callback requires an explicit release. Timeouts do not rely on simulated WebKit speed.
    @MainActor private final class Gate {
        private var waiting: CheckedContinuation<Void, Never>?
        private var entered: CheckedContinuation<Void, Never>?
        func hold() async {
            await withCheckedContinuation { pause in
                waiting = pause
                entered?.resume(); entered = nil
            }
        }
        func waitForRequest() async {
            if waiting != nil { return }
            await withCheckedContinuation { entered = $0 }
        }
        func release() { waiting?.resume(); waiting = nil }
    }

    /// Two real processes, a journal larger than the old 16-entry cap and no user/native stores.
    static func backlog(prepare: Bool, suite: String, prefs: UserDefaults) async throws {
        let idsKey = "fixture.ids", previousKey = "fixture.attempted"
        var ids = (prefs.stringArray(forKey: idsKey) ?? []).compactMap(UUID.init(uuidString:))
        var attempted: [UUID] = []
        if prepare {
            ids = (0..<23).map { _ in UUID() }
            prefs.set(ids.map(\.uuidString), forKey: idsKey)
            for id in ids {
                try require(WorkroomStoreWipe.retire(id, for: id, defaults: prefs), "Could not retain whole journal")
            }
            let first = Gate(), second = Gate()
            WorkroomStoreWipe.purgePending(defaults: prefs) { id in
                attempted.append(id)
                if attempted.count == 1 { await first.hold() } else { await second.hold() }
                return false
            }
            await first.waitForRequest()
            await second.waitForRequest()
            for id in ids where !attempted.contains(id) {
                let deferred = WorkroomStoreWipe.startRemoval(id, defaults: prefs, erase: { _ in
                    preconditionFailure("Erase started despite occupied slots")
                })
                await deferred.wait(upTo: .zero)
                try require(!deferred.removed && WorkroomStoreWipe.openStore(id, defaults: prefs).identifier != id,
                            "Other workspace could not reconnect while deletion slots were occupied")
            }
            try require(attempted.count == 2 && ids.allSatisfy { WorkroomStoreWipe.isPending($0, defaults: prefs) },
                        "Outstanding WebKit calls grew or retired UUIDs disappeared")
            prefs.set(attempted.map(\.uuidString), forKey: previousKey)
            try require(prefs.synchronize(), "Backlog checkpoint not saved")
            // This process exits with both callbacks withheld.
        } else {
            defer { prefs.removePersistentDomain(forName: suite); _ = prefs.synchronize() }
            let hung = (prefs.stringArray(forKey: previousKey) ?? []).compactMap(UUID.init(uuidString:))
            let active = ids.map { WorkroomStoreWipe.currentIdentifier(for: $0, defaults: prefs) }
            try require(ids.count == 23 && hung.count == 2 && Set(active).isDisjoint(with: ids), "Cold backlog or generations lost")
            func pass(succeeds: Bool, count: Int) async throws {
                attempted = []
                var live = 0, peak = 0, settled = 0
                WorkroomStoreWipe.purgePending(defaults: prefs) { id in
                    attempted.append(id)
                    live += 1; peak = max(peak, live)
                    await Task.yield()
                    live -= 1; settled += 1
                    return succeeds
                }
                let deadline = ContinuousClock.now + .seconds(2)
                while settled < count && ContinuousClock.now < deadline { await Task.yield() }
                try require(settled == count && live == 0 && peak <= 2, "Sweep exceeded its slots/budget or never drained")
            }
            try await pass(succeeds: false, count: 8)
            try require(Set(hung).isDisjoint(with: attempted), "Cold launch immediately retried the same two stalled stores")
            try require(ids.allSatisfy { WorkroomStoreWipe.isPending($0, defaults: prefs) }, "Unconfirmed deletes were discarded")
            for count in [8, 8, 7] { try await pass(succeeds: true, count: count) }
            try require(ids.allSatisfy { !WorkroomStoreWipe.isPending($0, defaults: prefs) }, "Sweep lost pending UUIDs")
            try require(ids.map { WorkroomStoreWipe.currentIdentifier(for: $0, defaults: prefs) } == active, "Sweep changed an active store")
            print("PASS 23 retirements survive restart with two nonresponding removals; rotating sweeps clean 8/8/7 while preserving all new connections")
        }
    }

    static func check(in prefs: UserDefaults, other: UUID) async throws {
        let project = UUID()
        try await writeMarker("before", id: project)
        try require(WorkroomStoreWipe.retire(project, for: project, defaults: prefs), "Could not retire original")
        let current = WorkroomStoreWipe.currentIdentifier(for: project, defaults: prefs)
        try require(current != project && !WorkroomStoreWipe.retire(project, for: project, defaults: prefs), "Stale removal rotated new connection")
        let clearGate = Gate(), eraseGate = Gate()
        var physicalRemovals = 0
        let job = WorkroomStoreWipe.startRemoval(project, defaults: prefs) {
            await clearGate.hold()
            return await WorkroomStoreWipe.clearLive(WKWebsiteDataStore(forIdentifier: project))
        } erase: { retiring in
            physicalRemovals += 1
            await eraseGate.hold()
            return await WorkroomStoreWipe.remove(retiring)
        }
        await clearGate.waitForRequest()
        await job.wait(upTo: .zero)
        try require(!job.removed && job.remainingRecords == nil, "A missing clear reply blocked UI or claimed success")
        try require(WorkroomStoreWipe.isPending(project, defaults: prefs), "Missing reply lost pending UUID")
        try require(WorkroomStoreWipe.openStore(project, defaults: prefs).identifier == current, "Reconnection opened retired store")
        try require(try await markerIn(WorkroomStoreWipe.openStore(project, defaults: prefs)) == nil, "Old records leaked after reconnect")
        try await writeMarker("after", id: current)
        clearGate.release()
        await eraseGate.waitForRequest()
        await job.wait(upTo: .zero)
        try require(job.remainingRecords == 0 && !job.removed, "Delayed remove lost confirmed records result")
        WorkroomStoreWipe.purgePending(defaults: prefs)
        try require(WorkroomStoreWipe.startRemoval(project, defaults: prefs) === job && physicalRemovals == 1, "Duplicate cleanup issued")
        try require(try await markerIn(WorkroomStoreWipe.openStore(other, defaults: prefs)) == "beta", "Pending A changed B")
        eraseGate.release()
        await job.wait(upTo: .seconds(20))
        try require(job.removed && !WorkroomStoreWipe.isPending(project, defaults: prefs), "Late reply not settled")
        try require(try await markerIn(WorkroomStoreWipe.openStore(project, defaults: prefs)) == "after", "Late remove wiped reconnected A")
        try require(try await markerIn(WorkroomStoreWipe.openStore(other, defaults: prefs)) == "beta", "Late remove wiped B")
        try require(await WorkroomStoreWipe.remove(current), "Could not clean fixture generation")
        print("PASS no-reply and delayed callbacks return control; real WebKit reconnect and B survive late erase")
    }
}
