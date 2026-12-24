#if os(macOS)
import AppKit
import ScreenControlCore
import os

// One session with a Mac B (docs/design/mac-to-mac-2026-11-01/DESIGN.md 5.1, 6.4–6.6, 12절). It shows B's pictures,
// tells the person what B said beside them, and sends to B only through the functions below that take a `HumanProof`
// (SR-26, SR-29): input from this Mac's hardware, the toolbar, the locked-Mac entry and 「이 Mac에서 삭제」. The
// exceptions send no input: `releaseHeld` only lets go on B of keys and buttons such a function pressed there, and
// `pointer(overPicture:)` only asks B to leave its pointer out of the picture while this Mac draws it (ScreenCursorShape). What the session
// decides lives in `ViewerSessionModel` (ScreenControlCore), where the checks reach it. It ends at once on this Mac's
// lock, sleep, user switch, window close or quit, and never reconnects by itself: 「다시 연결」 (ScreenReconnect) is the
// person's click, and it opens a new session through the list's ordinary connect path, never this one again.

@MainActor
final class ViewerSession {
    private static let videoLog = Logger(subsystem: "com.intenet.agentstozbycs.viewer", category: "video-profile")
    /// One line per connection with how long each step took (ScreenConnectionTimeline): no names, keys or addresses.
    private static let connectionLog = Logger(subsystem: "com.intenet.agentstozbycs.viewer", category: "connection")
    enum Ending {
        /// B closed the session with its signed goodbye: say why, from B's reason when it named one.
        case byMac
        /// The stream failed with no goodbye: the network went away, B stopped answering or sent something unreadable.
        case dropped
        /// The person ended it here: the window, ⌃⌥⌘, or 「끊기」.
        case here
        /// This Mac locked, slept or switched users (DESIGN 5.1 세션 경비).
        case guardTripped
    }

    let target: ViewerTarget
    let path: ScreenTargetPath
    private let viewer: ScreenViewer
    private let desktopTrust:CommunityDesktopTrustLease?
    private let requiresDesktopTrust:Bool
    private let ledger: ViewerTargetsLedger
    let commonRegistration: Bool
    private(set) var model: ViewerSessionModel
    private var tasks: [Task<Void, Never>] = []
    private var keyboardFence = ScreenKeyboardInputFence()
    private var keyboardDeadline: Task<Void, Never>?
    private var keyboardNotice: String?
    private var ended = false
    /// The locked-entry password to save behind Touch ID once B says it unlocked; dropped on any other outcome.
    private var pendingRemember: String?
    /// Whether the next locked entry is saved behind Touch ID once it unlocks B; on by default, for this run of the
    /// Viewer only (the Viewer reads no defaults: its source contract).
    @MainActor static var remembersLockedEntry = true
    var remembersLockedEntry: Bool {
        get { MainActor.assumeIsolated { Self.remembersLockedEntry } }
        set { MainActor.assumeIsolated { Self.remembersLockedEntry = newValue } }
    }
    var hasSavedPassword: Bool { ViewerMacPasswordVault.hasPassword(for: target.id) }
    private(set) var unlockNotice: String?
    private(set) var hasFirstPicture = false
    /// How long each step of this connection took, from the click in the list; nil for a session opened another way.
    private let timer: ScreenConnectionTimer?
    let route: ScreenLinkRoute
    /// The link as last read (ScreenLinkQuality.swift), and the last problem it had.
    private(set) var link = ScreenLinkSnapshot(measures: false)
    private(set) var lastProblem: String?
    private var longestStall: Duration?
    /// Whether 「다시 연결」 is offered once the session is over; decided when it ends.
    private(set) var reconnect = ScreenReconnect.notOffered(nil)
    /// The link row changed: only it is drawn again (the rest of the window keeps `changed`).
    var linkChanged: () -> Void = {}

    /// The window shows what changed.
    var changed: () -> Void = {}
    /// One picture for the display layer; a keyframe is asked for by the caller when the layer failed.
    var picture: (ScreenPicture) -> Void = { _ in }
    /// The session is over; the text says why.
    var finished: (String) -> Void = { _ in }
    /// B's pointer drawn here in B's shape while this Mac's pointer is over the picture and input goes to B; nil keeps
    /// the picture's own pointer (ScreenCursorShape.swift).
    var cursor: (NSCursor?) -> Void = { _ in }
    private var macCursor: NSCursor?
    private var pointerOverPicture = false
    private var macCursorHidden = false
    /// One request after another, so B ends with the last choice made here.
    private var cursorRequest: Task<Void, Never>?

    init(target: ViewerTarget, connected: ScreenTargetConnector.Connected, ledger: ViewerTargetsLedger, commonRegistration: Bool = false,
         timer: ScreenConnectionTimer? = nil) {
        self.target = target
        path = connected.path
        route = ScreenLinkRoute(connected.path)
        self.timer = timer
        viewer = connected.viewer
        self.ledger = ledger; self.commonRegistration = commonRegistration
        requiresDesktopTrust=connected.desktopTrust != nil
        desktopTrust=try? connected.desktopTrust.map { try CommunityDesktopTrustLease($0) }
        model = ViewerSessionModel(path: connected.path, started: .now,desktopTrust:desktopTrust)
    }

    func start() {
        if requiresDesktopTrust,desktopTrust?.current() == nil { end(.guardTripped,text:"기기 신뢰 확인이 만료되어 연결을 종료했습니다.");return }
        let viewer = viewer
        tasks.append(Task { [weak self] in
            for await notice in viewer.notices {
                guard let self, !self.ended else { return }
                self.hear(notice)
            }
        })
        tasks.append(Task { [weak self] in
            do {
                for try await picture in viewer.pictures() {
                    guard let self, !self.ended else { return }
                    if !self.hasFirstPicture { self.hasFirstPicture = true; self.firstPictureShown(); self.changed() }
                    self.picture(picture)
                }
                // The stream finishes only on B's goodbye (`.close`), with or without a reason.
                self?.end(.byMac, text: ScreenTargetText.ended(viewer.endReason))
            } catch {
                // A goodbye that came before the failure still stands; with none, the link failed.
                if viewer.endReason != nil { self?.end(.byMac, text: ScreenTargetText.ended(viewer.endReason)) }
                else { self?.end(.dropped, text: ScreenLinkText.dropped(error)) }
            }
        })
        tasks.append(Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard let self, !self.ended else { return }
                self.readLink(at: .now)
            }
        })
        if viewer.drawsMacCursor {
            tasks.append(Task { [weak self] in
                for await shape in viewer.cursorShapes {
                    guard let self, !self.ended else { return }
                    self.macCursor = Self.cursor(for: shape)
                    self.updateCursor()
                }
            })
        }
        tasks.append(Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(5))
                guard let self, !self.ended else { return }
                if self.desktopTrust != nil,self.desktopTrust?.current() == nil { self.end(.guardTripped,text:"기기 신뢰 권한의 현재 확인이 만료되어 연결을 종료했습니다.");return }
                // Read again every time: input that moved B's deadline later takes the warning down.
                if self.model.tick(at: .now) {
                    if self.model.limitWarningShown { NSSound.beep() }
                    self.changed()
                }
            }
        })
    }

    private func hear(_ notice: ScreenNotice) {
        if case .videoQuality(let quality) = notice {
            Self.videoLog.notice("Video profile applied: width=\(quality.maximumWidth, privacy: .public) fps=\(quality.framesPerSecond, privacy: .public) bitrate=\(quality.bitRate, privacy: .public)")
        }
        // Only what B said in this signed session changes the stored row (ViewerTargets.swift); read it fresh, so a
        // grant heard never undoes an address saved meanwhile.
        if let updated = model.hear(notice, stored: storedTarget), !commonRegistration {
            do { try ledger.replace(updated) } catch { model.storeWriteFailed(ScreenTargetText.listUpdateFailed) }
        }
        if case .keyboardState(let id, _, let result) = notice, id == keyboardFence.pending {
            _ = keyboardFence.reply(id: id, result: result)
            keyboardDeadline?.cancel()
            keyboardDeadline = nil
            keyboardNotice = result == .applied ? nil : "Mac에서 키보드 상태를 바꾸지 못했습니다."
        }
        switch notice {
        case .macUnlocked:
            if let password = pendingRemember { try? ViewerMacPasswordVault.save(password, for: target.id) }
            pendingRemember = nil
            unlockNotice = unlockNotice == nil ? nil : "B 잠금을 해제했습니다. 바로 조작할 수 있습니다."
        case .textAndReturnResult(_, .blocked), .textAndReturnResult(_, .unknown):
            pendingRemember = nil
            unlockNotice = nil
        default: break
        }
        if model.needsRelease { releaseHeld() }
        updateCursor()
        changed()
    }

    /// Whether the person's keyboard and pointer go to B now.
    var sendsInput: Bool { model.sendsInput && keyboardFence.pending == nil }
    var isTrustedDeviceSession:Bool { requiresDesktopTrust }
    func renewDesktopTrust(controller:CommunityAuthorization,receiver:CommunityAuthorization) {
        guard let desktopTrust,!ended else { return }
        do { try desktopTrust.renew(controller:controller,receiver:receiver) }
        catch { end(.guardTripped,text:"기기 신뢰 권한이 변경되었거나 만료되어 연결을 종료했습니다.") }
    }
    @discardableResult
    func sendTrusted(_ input: InputEvent) -> Bool {
        guard desktopTrust?.current()?.canControl == true, !ended, sendsInput, model.admit(input, at: .now) else { return false }
        viewer.input(input)
        return true
    }
    enum TrustedAction { case chord([UInt16],KeyModifiers),navigate(ScreenSpaceAction),pause(Bool) }
    func performTrusted(_ action:TrustedAction) {
        guard !ended,desktopTrust?.current() != nil else { return }
        switch action {
        case .chord(let keys,let modifiers): guard desktopTrust?.current()?.canControl == true else { return };sendChordEvents(keys,modifiers:modifiers)
        case .navigate(let action): guard desktopTrust?.current()?.canControl == true,model.admitControl(at:.now) else { return };try? viewer.desktopControl(.navigateSpace(action))
        case .pause(let paused): model.setPausedHere(paused);if model.needsRelease { releaseHeld() };updateCursor();changed()
        }
    }
    var pausedHere: Bool { model.pausedHere }
    var inputHeldAtMac: Bool { model.state.inputHeldAtMac }
    var inputHeldHelp: String {
        let step = isTrustedDeviceSession
            ? "대상 Mac의 AgentsToZ Screen → 「Mac 연결」에서 ‘입력 보류 · 계정 소유자 확인…’을 누르세요."
            : "화면 연결 막대에서 ‘다시 넘기기’를 누르세요."
        return "\(target.displayName)에서 입력을 보류했습니다. \(step)"
    }
    var bandLines: [String] {
        model.bandLines + (keyboardNotice.map { [$0] } ?? []) + (fileStatus.map { [$0] } ?? []) + (pullStatus.map { [$0] } ?? [])
    }

    // MARK: Files (ScreenFileTransfer.swift)

    /// B saves files this window sends: a device-trust session whose both ends offered files. B still refuses them while
    /// the session may only watch or the person at B holds its input, and says so.
    var acceptsFiles: Bool { !ended && isTrustedDeviceSession && viewer.acceptsFiles }
    private(set) var fileStatus: String?
    /// What the last batch saved on B, by the id B knows it by: 「상대 Mac에서 열기」 opens one or shows them all.
    private(set) var savedOnMac: [UInt32] = []
    private var fileTask: Task<Void, Never>?
    private var fileGeneration = 0

    fileprivate func fileProgress(_ progress: ScreenFileProgress, generation: Int) {
        guard fileGeneration == generation, fileTask != nil else { return }
        fileStatus = ViewerFileText.progress(progress)
        changed()
    }

    /// Sends what the person dropped on the picture or chose in 「파일 보내기…」, one file after another, into the fixed
    /// folder B keeps for this Mac. Only file URLs the person handed over; never a pasteboard, a folder or a path B names.
    func sendFiles(_ urls: [URL]) {
        guard acceptsFiles, !urls.isEmpty else { return }
        guard fileTask == nil else { fileStatus = ViewerFileText.stillSending; changed(); return }
        guard desktopTrust?.current()?.canControl == true else { fileStatus = ViewerFileText.viewOnly; changed(); return }
        fileGeneration += 1
        let generation = fileGeneration
        fileStatus = ViewerFileText.starting(urls.count)
        changed()
        let reporter = ViewerFileProgressReporter(self, generation: generation)
        fileTask = Task { [weak self, viewer] in
            let results = await viewer.sendFiles(urls) { progress in
                Task { @MainActor in reporter.report(progress) }
            }
            guard let self, self.fileGeneration == generation else { return }
            self.fileTask = nil
            self.fileStatus = results.map(ViewerFileText.summary) ?? ViewerFileText.stillSending
            let saved = (results ?? []).compactMap { result -> UInt32? in if case .saved(let id, _) = result { id } else { nil } }
            if !saved.isEmpty { self.savedOnMac = saved }
            self.changed()
        }
    }

    /// Opens on B the file just sent, or shows the files just sent in Finder there: what the person would do there with a
    /// double-click, so only while this session may control. B decides whether a file opens or is only shown.
    func openSentFilesOnMac() {
        guard acceptsFiles, let first = savedOnMac.first, fileTask == nil else { return }
        guard desktopTrust?.current()?.canControl == true else { fileStatus = ViewerFileText.viewOnly; changed(); return }
        let one = savedOnMac.count == 1
        fileGeneration += 1
        let generation = fileGeneration
        fileTask = Task { [weak self, viewer] in
            let result = await viewer.showFiles(first, open: one)
            guard let self, self.fileGeneration == generation else { return }
            self.fileTask = nil
            self.fileStatus = ViewerFileText.shown(result, one: one)
            self.changed()
        }
    }

    // MARK: 가져오기 (ScreenFilePull.swift)

    /// B lets the person pick files there and sends them back here: a device-trust session whose both ends agreed to it,
    /// beside files. B still refuses while the session may only watch or the person at B paused remote input, and says so.
    var pullsFiles: Bool { !ended && isTrustedDeviceSession && viewer.pullsFiles }
    var isPulling: Bool { pullTask != nil }
    private(set) var pullStatus: String?
    /// What 가져오기 saved on this Mac in this session: the only files 「Finder에서 보기」 selects.
    private(set) var pulledHere: [URL] = []
    private var pullTask: Task<Void, Never>?
    private var pullGeneration = 0

    /// Where B's files land here: `~/AgentsToZ 받은 파일/<B의 이름>/`, the folder B keeps for this Mac turned around.
    var pullFolder: URL { ScreenFileInbox.folder(forSender: target.displayName) }

    fileprivate func pullProgress(_ progress: ScreenFilePullProgress, generation: Int) {
        guard pullGeneration == generation, pullTask != nil else { return }
        pullStatus = ViewerPullText.progress(progress)
        changed()
    }

    /// Asks B to show its open panel; the person picks files there through the picture and B sends them here. Only while
    /// this session may control, since the panel is worked through the remote screen. Nothing here opens what arrives.
    func pullFiles() {
        guard pullsFiles, pullTask == nil else { return }
        guard desktopTrust?.current()?.canControl == true else { pullStatus = ViewerPullText.viewOnly; changed(); return }
        pullGeneration += 1
        let generation = pullGeneration
        pullStatus = ViewerPullText.waiting
        changed()
        let reporter = ViewerPullProgressReporter(self, generation: generation)
        let folder = pullFolder
        pullTask = Task { [weak self, viewer] in
            let result = await viewer.pullFiles(into: folder) { progress in
                Task { @MainActor in reporter.report(progress) }
            }
            guard let self, self.pullGeneration == generation else { return }
            self.pullTask = nil
            if let result { self.pulledHere += result.saved }
            self.pullStatus = result.map(ViewerPullText.summary) ?? ViewerPullText.busy
            self.changed()
        }
    }

    /// Stops the pull running now: what is still arriving is thrown away and B is told.
    func cancelPull() {
        guard pullTask != nil else { return }
        Task { [viewer] in await viewer.cancelPull() }
    }

    /// Selects this session's pulled files in Finder here. Never opens or runs them.
    func revealPulledFiles() {
        guard !pulledHere.isEmpty else { return }
        NSWorkspace.shared.activateFileViewerSelecting(pulledHere)
    }
    var addressOffer: ViewerAddressOffer { commonRegistration ? .none : model.addressOffer }
    var waitingForRemoteUnlock: Bool { !ended && !hasFirstPicture && model.state.locked == true }
    var lockedEntry: ViewerLockedEntry { model.lockedEntry }
    var holdsAnyButton: Bool { !model.held.buttons.isEmpty }
    func holds(_ button: MouseButton) -> Bool { model.held.buttons.contains(button) }

    var canUseVirtualKeyboard: Bool { !ended && model.state.locked == false && sendsInput }
    var canSaveScreenCapture: Bool {
        !ended && model.state.locked == false && (!requiresDesktopTrust || desktopTrust?.current() != nil)
    }
    var keyboardState: ScreenKeyboardState? { model.state.keyboard }
    var virtualKeyboardUnavailableMessage: String? {
        guard !canUseVirtualKeyboard else { return nil }
        let state = model.state
        if state.inputHeldAtMac { return "글은 미리 작성할 수 있습니다. 보류를 해제하고 입력이 가능해지면 ‘보내기’를 누르세요." }
        if state.locked == true { return "대상 Mac의 잠금을 해제한 뒤 보낼 수 있습니다." }
        if state.locked == nil || state.grant == nil { return "대상 Mac의 잠금과 입력 권한을 확인 중입니다." }
        if state.grant == .view || state.inputAvailability == .viewOnly { return "보기 전용 연결입니다. 입력을 보내려면 대상 Mac의 조작 권한이 필요합니다." }
        if model.pausedHere { return "이 창에서 입력을 일시 정지했습니다. ‘입력 재개’를 누르세요." }
        if keyboardFence.pending != nil { return "대상 Mac의 키보드 상태를 확인 중입니다." }
        switch state.inputAvailability {
        case .localActivity?: return "대상 Mac의 입력 상태를 확인 중입니다. 입력이 가능해지면 ‘보내기’를 누르세요."
        case .secureInput?: return "대상 Mac에서 보안 입력을 마친 뒤 다시 보내세요."
        case .permissionsRequired?, .monitorUnavailable?:
            return "대상 Mac의 「Mac 연결」에서 손쉬운 사용·입력 모니터링 상태를 확인하세요."
        case .notificationsUnconfirmed?:
            return "대상 Mac의 「Mac 연결」에서 알림·원격 중단 연결 상태를 확인하세요."
        case .controlNotInThisBuild?: return "대상 Mac의 AgentsToZ Screen에서 조작을 지원하는 버전이 필요합니다."
        case .ready?, nil: return state.inputPaused ? "원격 입력이 일시 정지됐습니다. 입력이 가능해지면 ‘보내기’를 누르세요." : nil
        case .viewOnly?: return nil
        }
    }

    func sendComposedText(_ text: String, proof: HumanProof?) -> Bool {
        let event = InputEvent.text(text)
        guard canUseVirtualKeyboard, admitsVirtualActuation(proof), text.utf8.count <= InputCodec.maxTextBytes,
              (try? InputCodec.decode(InputCodec.encode(event))) == event else { return false }
        if isTrustedDeviceSession { return sendTrusted(event) }
        guard let proof else { return false }
        return send(event, proof: proof)
    }

    private func admitsVirtualActuation(_ proof: HumanProof?) -> Bool {
        if isTrustedDeviceSession { return desktopTrust?.current()?.canControl == true }
        return proof != nil
    }

    func sendVirtualKey(_ code: UInt16, modifiers: KeyModifiers, proof: HumanProof?) -> Bool {
        guard canUseVirtualKeyboard, admitsVirtualActuation(proof), keyboardFence.pending == nil else { return false }
        if isTrustedDeviceSession {
            performTrusted(.chord([code], modifiers))
        } else if let proof {
            sendChord([code], modifiers: modifiers, proof: proof)
        }
        return true
    }

    func changeVirtualKeyboard(_ action: ScreenKeyboardAction, proof: HumanProof?) {
        guard canUseVirtualKeyboard, admitsVirtualActuation(proof), keyboardState != nil,
              model.admitControl(at: .now), let id = keyboardFence.begin() else { return }
        releaseHeld()
        do {
            try viewer.desktopControl(.keyboardAction(id: id, action))
        } catch {
            keyboardFence.cancel()
            keyboardNotice = "Mac에서 키보드 상태를 바꿀 수 없습니다."
            changed()
            return
        }
        keyboardNotice = "Mac의 키보드 상태를 확인하는 중입니다."
        keyboardDeadline = Task { [weak self] in
            guard (try? await Task.sleep(for: .seconds(3))) != nil, let self, self.keyboardFence.pending == id else { return }
            self.end(.guardTripped, text: "Mac의 키보드 상태를 확인하지 못해 연결을 끝냈습니다.")
        }
        changed()
    }

    // MARK: Sending to B — each takes the proof that this Mac's person, with its hardware, did it.

    /// One input event the forwarder let through (`HumanActions.forwardProof`).
    @discardableResult
    func send(_ event: InputEvent, proof: HumanProof) -> Bool {
        guard !ended, sendsInput, model.admit(event, at: .now) else { return false }
        viewer.input(event)
        return true
    }

    /// A toolbar key combination such as ⌘Tab: pressed and released in order.
    func sendChord(_ keys: [UInt16], modifiers: KeyModifiers, proof: HumanProof) {
        sendChordEvents(keys,modifiers:modifiers)
    }
    private func sendChordEvents(_ keys:[UInt16],modifiers:KeyModifiers) {
        guard !ended, model.sendsInput, keyboardFence.pending == nil else { return }
        var events: [InputEvent] = []
        var held = KeyModifiers()
        for (code, modifier) in Self.modifierKeys where modifiers.contains(modifier) {
            held.insert(modifier)
            events.append(.key(code: code, isDown: true, modifiers: held))
        }
        for key in keys {
            events.append(.key(code: key, isDown: true, modifiers: held))
            events.append(.key(code: key, isDown: false, modifiers: held))
        }
        for (code, modifier) in Self.modifierKeys.reversed() where modifiers.contains(modifier) {
            held.remove(modifier)
            events.append(.key(code: code, isDown: false, modifiers: held))
        }
        for event in events where model.admit(event, at: .now) { viewer.input(event) }
    }

    /// Mission Control and the Spaces arrows (version-3 controls).
    func navigate(_ action: ScreenSpaceAction, proof: HumanProof) {
        guard !ended, model.admitControl(at: .now) else { return }
        try? viewer.desktopControl(.navigateSpace(action))
    }

    /// The locked-Mac entry (D-3, SR-28): one `textAndReturn` from the hardware-filled buffer, only while the entry is
    /// open (`ViewerSessionModel.lockedEntry`).
    func sendLockedEntry(_ buffer: inout ViewerSecureBuffer, proof: HumanProof) {
        sendLockedEntry(&buffer, remember: remembersLockedEntry, proof: proof)
    }

    private func sendLockedEntry(_ buffer: inout ViewerSecureBuffer, remember: Bool, proof: HumanProof) {
        guard !ended, let event = model.takeLockedEntry(&buffer, at: .now) else { return }
        if remember, case let .textAndReturn(_, text) = event { pendingRemember = text } else { pendingRemember = nil }
        unlockNotice = "B 잠금을 해제하는 중…"
        viewer.input(event)
        changed()
        tasks.append(Task { @MainActor [weak self] in
            guard (try? await Task.sleep(for: .seconds(12))) != nil, let self, !self.ended,
                  self.model.state.locked == true, self.unlockNotice == "B 잠금을 해제하는 중…" else { return }
            self.pendingRemember = nil
            self.unlockNotice = "B가 아직 잠겨 있습니다. 암호가 맞는지 확인한 뒤 다시 입력하세요."
            self.changed()
        })
    }

    /// 「Touch ID로 잠금 해제」: B's saved password, read after Touch ID, sent once as the locked entry.
    func unlockWithSavedPassword(proof: HumanProof) async {
        guard !ended, lockedEntry == .open else { return }
        do {
            let password = try await ViewerMacPasswordVault.read(for: target.id, reason: "\(target.name)의 잠금을 해제합니다")
            var buffer = ViewerSecureBuffer()
            guard buffer.type(password, refusal: nil) else { unlockNotice = "저장된 암호를 보낼 수 없습니다."; changed(); return }
            sendLockedEntry(&buffer, remember: false, proof: proof)
        } catch ViewerMacPasswordVault.VaultError.cancelled {
            unlockNotice = nil
        } catch {
            unlockNotice = "저장된 암호를 읽지 못했습니다. 암호를 직접 입력하세요."
        }
        changed()
    }

    func forgetSavedPassword() {
        ViewerMacPasswordVault.delete(for: target.id)
        unlockNotice = "저장된 암호를 지웠습니다."
        changed()
    }

    /// 「이 Mac에서 삭제」 while connected: asks B once to remove this controller (DESIGN 6.6). Sent at most once; whatever
    /// B does, it is never sent again (SR-31).
    func unenroll(proof: HumanProof) async -> Bool {
        guard !ended, !commonRegistration else { return false }
        do {
            try await viewer.unenrollSelf()
            return true
        } catch {
            return false
        }
    }

    /// Lets go on B of every key and button this session pressed there (each through `send(_:proof:)` or `sendChord`),
    /// when input stops going to B: the window lost the keyboard focus, the person paused, or B or the gate closed it.
    /// It sends releases only, never a press, so it needs no proof of its own.
    func releaseHeld() {
        guard !ended else { return }
        for event in model.releaseHeld() { viewer.input(event) }
    }

    // MARK: Local choices

    /// 「입력 일시 정지」 / 「입력 재개」. Pausing lets go of what B holds and sends nothing new; resuming only lets the
    /// forwarder send again.
    func setPausedHere(_ paused: Bool, proof: HumanProof) {
        model.setPausedHere(paused)
        if model.needsRelease { releaseHeld() }
        updateCursor()
        changed()
    }

    /// 「주소 저장」: the person saves the address B named, with a hardware click (DESIGN 8절). A failed write keeps the
    /// offer and says so.
    func saveOfferedAddress(proof: HumanProof) {
        guard !commonRegistration, let route = model.offeredAddress else { return }
        do {
            try ledger.replace(storedTarget.savingAddress(route))
            model.addressSaved()
        } catch {
            model.storeWriteFailed(ScreenTargetText.addressSaveFailed)
        }
        changed()
    }

    func noteDroppedInput() {
        if model.noteDroppedInput() { changed() }
    }

    func requestKeyframe() { Task { [viewer] in try? await viewer.requestKeyframe() } }

    /// Where this Mac's pointer is, from the input forwarder. Over the picture, with input going to B and B's shape known,
    /// the pointer is drawn here and B leaves its own out of the picture, so the pointer moves with the hand; anywhere else
    /// B's pointer is in the picture again, for whoever watches. Changes only how B's picture shows its pointer.
    func pointer(overPicture inside: Bool) {
        guard inside != pointerOverPicture else { return }
        pointerOverPicture = inside
        updateCursor()
    }

    private func updateCursor() {
        // `model.sendsInput`, not `sendsInput`: a keyboard-state reply in flight must not flicker the pointer.
        let controls = !requiresDesktopTrust || desktopTrust?.current()?.canControl == true
        let draws = !ended && viewer.drawsMacCursor && macCursor != nil && pointerOverPicture && model.sendsInput && controls
        cursor(draws ? macCursor : nil)
        guard draws != macCursorHidden, !ended else { return }
        macCursorHidden = draws
        let previous = cursorRequest
        cursorRequest = Task { [viewer] in
            await previous?.value
            try? await viewer.setMacCursorHidden(draws)
        }
    }

    static func cursor(for shape: ScreenCursorShape) -> NSCursor? {
        guard let image = NSImage(data: shape.png) else { return nil }
        image.size = NSSize(width: Int(shape.width), height: Int(shape.height))
        return NSCursor(image: image, hotSpot: NSPoint(x: Int(shape.hotX), y: Int(shape.hotY)))
    }

    // MARK: The link (ScreenLinkQuality.swift)

    /// The one line under the picture.
    var linkLine: String { ScreenLinkText.line(route, link) }
    /// The lines under 「자세히」.
    var linkDetails: [String] {
        ScreenLinkText.detailLines(route, link, timeline: timer?.timeline, lastProblem: lastProblem)
    }
    /// 「다시 연결」 in the open window: only while B has stopped answering, and never while B holds or lowered its input.
    var offersReconnect: Bool { !ended && ScreenReconnect.offersWhileOpen(stalled: link.stalled, state: model.state) }

    private func readLink(at now: ContinuousClock.Instant) {
        let before = (linkLine, linkDetails, offersReconnect)
        link = viewer.linkQuality(at: now)
        if link.stalled, let waited = link.unanswered {
            longestStall = max(longestStall ?? .zero, waited)
            lastProblem = ScreenLinkText.stall(waited, recovered: false)
        } else if let longest = longestStall {
            // B answered again: what the stall was stays as the last problem.
            lastProblem = ScreenLinkText.stall(longest, recovered: true)
            longestStall = nil
        }
        if before != (linkLine, linkDetails, offersReconnect) { linkChanged() }
    }

    private func firstPictureShown() {
        guard let timer else { return }
        timer.reached(.displaying)
        let timeline = timer.timeline
        let route: String = switch self.route {
        case .nearby: "nearby"
        case .privateNetwork: "private-network"
        case .community: "community"
        }
        link = viewer.linkQuality(at: .now)
        let video = link.videoDirect == true ? "direct" : "relay"
        Self.connectionLog.notice("Connection timeline: route=\(route, privacy: .public) video=\(video, privacy: .public) probe=\(self.link.measures, privacy: .public) \(timeline.logFields, privacy: .public)")
    }

    func end(_ ending: Ending, text: String? = nil) {
        guard !ended else { return }
        let how: ScreenSessionEnding = switch ending {
        case .byMac: .goodbye(viewer.endReason)
        case .dropped: .dropped
        case .here: .here
        case .guardTripped: .guardTripped
        }
        reconnect = ScreenReconnect.decide(how, state: model.state)
        ended = true;desktopTrust?.invalidate()
        pendingRemember = nil
        keyboardDeadline?.cancel()
        keyboardDeadline = nil
        keyboardFence.cancel()
        for task in tasks { task.cancel() }
        tasks.removeAll()
        fileTask?.cancel()
        fileTask = nil
        // Closing the viewer below ends a pull there too: what is still arriving is thrown away.
        pullTask?.cancel()
        pullTask = nil
        cursorRequest?.cancel()
        cursorRequest = nil
        cursor(nil)
        Task { [viewer] in await viewer.close() }
        var message: String = switch ending {
        case .byMac: text ?? ScreenTargetText.ended(viewer.endReason)
        case .dropped: text ?? "연결이 끊겼습니다"
        case .here: text ?? "연결을 끝냈습니다"
        case .guardTripped: text ?? ScreenTargetText.guardTripped
        }
        if case .notOffered(let why?) = reconnect { message += " · " + why }
        finished(message)
    }

    var isOver: Bool { ended }

    /// The row as stored now, or as connected when the list cannot be read.
    private var storedTarget: ViewerTarget { commonRegistration ? target : (ledger.targets?.first { $0.id == target.id } ?? target) }

    static let modifierKeys: [(UInt16, KeyModifiers)] = [(0x37, .command), (0x38, .shift), (0x3A, .option), (0x3B, .control)]
}

/// Carries progress back to the session that started the batch, and to no later one.
@MainActor
final class ViewerFileProgressReporter {
    private weak var session: ViewerSession?
    private let generation: Int
    init(_ session: ViewerSession, generation: Int) { self.session = session; self.generation = generation }
    func report(_ progress: ScreenFileProgress) { session?.fileProgress(progress, generation: generation) }
}

/// The same for 가져오기: progress reaches only the pull that asked for it.
@MainActor
final class ViewerPullProgressReporter {
    private weak var session: ViewerSession?
    private let generation: Int
    init(_ session: ViewerSession, generation: Int) { self.session = session; self.generation = generation }
    func report(_ progress: ScreenFilePullProgress) { session?.pullProgress(progress, generation: generation) }
}

/// What the session window says about files it sends.
enum ViewerFileText {
    static let folder = "「AgentsToZ 받은 파일」"
    static let stillSending = "이전 파일을 아직 보내는 중입니다. 끝나면 다시 보내 주세요."
    static let viewOnly = "보기만 연결에서는 파일을 보낼 수 없습니다."
    static let dropHint = "파일을 원격 화면에 끌어 놓으면 상대 Mac으로 보냅니다."

    static let openOnMac = "상대 Mac에서 열기"

    static func shown(_ result: Result<Bool, ScreenFileShowFailure>?, one: Bool) -> String {
        switch result {
        case .success(true)?: "상대 Mac에서 파일을 열었습니다."
        case .success(false)?: one ? "실행될 수 있는 파일이라 상대 Mac의 Finder에서 보여 줍니다." : "상대 Mac의 Finder에서 보낸 파일을 보여 줍니다."
        case .failure(.refused(let reason))?: reason.text
        case .failure(.failed)?: "상대 Mac이 답하지 않습니다."
        case nil: stillSending
        }
    }

    static func starting(_ count: Int) -> String { count == 1 ? "파일을 보내는 중…" : "파일 \(count)개를 보내는 중…" }

    static func progress(_ progress: ScreenFileProgress) -> String {
        let percent = progress.size == 0 ? 100 : Int(progress.sent * 100 / progress.size)
        let count = progress.count > 1 ? " (\(progress.index)/\(progress.count))" : ""
        return "보내는 중\(count): \(progress.name) \(percent)%"
    }

    static func summary(_ results: [ScreenFileSendResult]) -> String {
        let saved = results.filter { if case .saved = $0 { true } else { false } }.count
        let firstProblem = results.lazy.compactMap { result -> String? in
            switch result {
            case .saved: nil
            case .refused(let reason): reason.text
            case .failed(let text): text
            }
        }.first
        guard let firstProblem else {
            return "파일 \(saved)개를 상대 Mac의 \(folder) 폴더에 보냈습니다."
        }
        if saved == 0 { return results.count == 1 ? "보내지 못했습니다: \(firstProblem)" : "파일 \(results.count)개를 보내지 못했습니다: \(firstProblem)" }
        return "\(saved)개 보냄 · \(results.count - saved)개 못 보냄: \(firstProblem)"
    }
}

/// What the session window says about 가져오기 (ScreenFilePull.swift). Files land here and are only ever shown in Finder.
enum ViewerPullText {
    static let button = "상대 Mac에서 가져오기…"
    static let cancel = "가져오기 취소"
    static let reveal = "Finder에서 보기"
    static let help = "상대 Mac 화면에 파일 고르기 창을 띄웁니다. 그 창에서 고른 파일을 이 Mac의 \(ViewerFileText.folder) 폴더로 가져옵니다. 가져온 파일은 열지 않습니다."
    static let revealHelp = "이번 연결에서 가져온 파일을 이 Mac의 Finder에서 선택해 보여 줍니다. 파일을 열지는 않습니다."
    static let waiting = "상대 Mac 화면에 뜬 창에서 가져올 파일을 고르세요."
    static let busy = "가져오기가 이미 진행 중입니다."
    static let viewOnly = "보기만 연결에서는 파일을 가져올 수 없습니다."

    static func progress(_ progress: ScreenFilePullProgress) -> String {
        let percent = progress.size == 0 ? 100 : Int(progress.received * 100 / progress.size)
        let count = progress.count > 1 ? " (\(progress.index)/\(progress.count))" : ""
        return "가져오는 중\(count): \(progress.name) \(percent)%"
    }

    static func summary(_ result: ScreenFilePullResult) -> String {
        var parts: [String] = []
        if !result.saved.isEmpty {
            parts.append("파일 \(result.saved.count)개를 가져왔습니다. 이 Mac의 \(ViewerFileText.folder) 폴더에 있습니다.")
        }
        if let first = result.refused.first { parts.append("\(result.refused.count)개는 가져오지 못했습니다: \(first.pullText)") }
        if result.skipped > 0 {
            parts.append("고른 것 중 \(result.skipped)개는 빠졌습니다(폴더·링크·읽을 수 없는 파일·4GB 초과·\(ScreenFileMessage.maxPullFiles)개 초과).")
        }
        switch result.end {
        case nil: if parts.isEmpty { parts.append("가져온 파일이 없습니다.") }
        case .stopped(let stop)?: parts.append(stop.text)
        case .cancelled?: parts.append("가져오기를 취소했습니다.")
        case .expired?: parts.append("15분 동안 진행이 없어 가져오기를 멈췄습니다.")
        case .mismatched?: parts.append("상대 Mac이 순서에 맞지 않게 보내 가져오기를 멈췄습니다.")
        case .sessionEnded?: parts.append("연결이 끝나 가져오기를 멈췄습니다.")
        }
        return parts.joined(separator: " ")
    }
}
#endif
