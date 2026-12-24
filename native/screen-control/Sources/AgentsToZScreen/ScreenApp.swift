#if os(macOS)
import AppKit
import Carbon.HIToolbox
import CoreImage.CIFilterBuiltins
import ScreenControlCore
import ScreenHost
import ServiceManagement
import SwiftUI

/// How this launch was asked for: `--show` (the main app's 「AgentsToZ Screen 열기」) opens the status window.
enum ScreenLaunch {
    nonisolated(unsafe) static var showWindow = false
    /// `--quiet`: the main app reopening a Screen that crashed (screen_helper.rs) opens no window over the person's work.
    nonisolated(unsafe) static var quiet = false
}

/// The one service of this process, shared by the menu, the windows and the app delegate.
@MainActor enum ScreenShared {
    static let service = ScreenService()
}

/// AgentsToZ Screen in the menu bar: on and off, the device registration window, registered devices, and the two
/// permissions it alone holds. The status window says the same in plain view; it opens when the main app or Finder
/// opens AgentsToZ Screen, so the person sees where the switch is instead of nothing.
struct ScreenMenuApp: App {
    @NSApplicationDelegateAdaptor(ScreenAppDelegate.self) private var delegate
    private let service = ScreenShared.service

    var body: some Scene {
        MenuBarExtra {
            ScreenMenu(service: service)
        } label: {
            Image(systemName: service.session != nil ? "rectangle.inset.filled.and.person.filled"
                  : service.isOn ? "display" : service.isWaiting ? "wifi.exclamationmark" : "display.and.arrow.down")
        }
        .menuBarExtraStyle(.menu)
    }
}

/// ⌃⌥⌘. ends the session from the Mac keyboard (DESIGN 「3) 세션 동안」). Registered only while a device is
/// connected, so the keys belong to other apps the rest of the time. A Carbon hot key needs no permission.
@MainActor
enum EndSessionHotKey {
    static let label = "⌃⌥⌘."
    private static var registered: EventHotKeyRef?
    private static var handler: EventHandlerRef?

    static func update(active: Bool) {
        if active, registered == nil {
            if handler == nil {
                var pressed = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
                InstallEventHandler(GetApplicationEventTarget(), { _, _, _ in
                    DispatchQueue.main.async { MainActor.assumeIsolated { ScreenShared.service.disconnect() } }
                    return noErr
                }, 1, &pressed, nil, &handler)
            }
            RegisterEventHotKey(UInt32(kVK_ANSI_Period), UInt32(cmdKey | optionKey | controlKey),
                                EventHotKeyID(signature: 0x415A_5353, id: 1), GetApplicationEventTarget(), 0, &registered)
        } else if !active, let key = registered {
            UnregisterEventHotKey(key)
            registered = nil
        }
    }
}

@MainActor
final class ScreenAppDelegate: NSObject, NSApplicationDelegate {
    private var refresh: Timer?

    /// Follows the session so the end-session hot key exists only while someone is connected.
    private func watchSession() {
        withObservationTracking {
            EndSessionHotKey.update(active: ScreenShared.service.session != nil)
        } onChange: {
            Task { @MainActor [weak self] in self?.watchSession() }
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        watchSession()
        ScreenShared.service.startCommunityRegistration()
        ControllerSectionActions.connect(ScreenShared.service)
        ScreenSessionBar.shared.start() // the floating session bar follows the session by itself (ScreenSessionBar.swift)
        // A login item opens quietly in the menu bar; the main app, Finder or `open` show where things are.
        if !ScreenLaunch.quiet, ScreenLaunch.showWindow || !Self.launchedAsLoginItem { PanelWindows.showStatus() }
        // Permissions change in System Settings without telling this app. The status is written only when it changed.
        refresh = Timer.scheduledTimer(withTimeInterval: 10, repeats: true) { _ in
            MainActor.assumeIsolated { ScreenShared.service.publishStatus() }
        }
    }

    /// Opening AgentsToZ Screen again while it runs (the main app's button, Finder, Spotlight) shows the status window.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        PanelWindows.showStatus()
        return false
    }

    private static var launchedAsLoginItem: Bool {
        guard let event = NSAppleEventManager.shared().currentAppleEvent, event.eventID == kAEOpenApplication else { return false }
        return event.paramDescriptor(forKeyword: keyAEPropData)?.enumCodeValue == keyAELaunchedAsLogInItem
    }
}

/// The two windows, kept by AppKit so the app delegate can open them too. Closing one drops it; the next opening
/// starts fresh. Closing the registration window refuses whatever was waiting (the QR closes with it).
@MainActor
enum PanelWindows {
    private static var open: [String: NSWindow] = [:]
    private final class Closer: NSObject, NSWindowDelegate {
        let id: String
        let onClose: () -> Void
        init(id: String, onClose: @escaping () -> Void) { self.id = id; self.onClose = onClose }
        func windowWillClose(_ notification: Notification) {
            MainActor.assumeIsolated {
                PanelWindows.open[id] = nil
                PanelWindows.closers[id] = nil
                onClose()
            }
        }
    }
    private static var closers: [String: Closer] = [:]

    static func showStatus() {
        show(id: "status", title: "Mac 연결") { StatusPanel(service: ScreenShared.service) }
    }

    static func showRegistration(community: Bool = false) {
        if let window = open["registration"] {
            NSApp.activate()
            window.makeKeyAndOrderFront(nil)
            return
        }
        let service = ScreenShared.service
        Task { await service.startRegistration(community: community) }
        show(id: "registration", title: "Mac 화면 기기 등록", onClose: {
            service.cancelRegistration()
        }) { RegistrationPanel(service: service) { close("registration") } }
    }

    static func close(_ id: String) { open[id]?.close() }

    private static func show<Content: View>(id: String, title: String, onClose: @escaping () -> Void = {},
                                            @ViewBuilder content: () -> Content) {
        if let window = open[id] {
            NSApp.activate()
            return window.makeKeyAndOrderFront(nil)
        }
        let window = NSWindow(contentViewController: NSHostingController(rootView: content()))
        window.title = title
        window.styleMask = [.titled, .closable]
        window.isReleasedWhenClosed = false
        let closer = Closer(id: id, onClose: onClose)
        window.delegate = closer
        closers[id] = closer
        open[id] = window
        window.center()
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
    }
}

struct ScreenMenu: View {
    let service: ScreenService

    var body: some View {
        Button("Mac 연결 열기…") { PanelWindows.showStatus() }
        Divider()
        switch service.power {
        case .off(let reason):
            Text("이 Mac · 원격 허용 꺼짐")
            if let reason { Text(reason) }
            if service.unifiedReceivingRegistered { Button("원격 허용 켜기…") { PanelWindows.showStatus() } }
        case .starting:
            Text("이 Mac · 켜는 중…")
        case .on(let address):
            Text("이 Mac · 원격 허용 켜짐 · \(address)")
            if service.keepsTrustedReceiving { Text("끌 때까지 켜 둠") }
            Button("끄기") { service.turnOff() }
                .accessibilityIdentifier(ScreenReducingControl.menuOff)
        case .waiting(let waiting):
            let text = NetworkText(waiting)
            Text("이 Mac · \(text.title)")
            Text(text.detail)
            if text.canApprove {
                Button("이 네트워크 승인 (Touch ID)…") { Task { await service.approveCurrentNetwork() } }
            }
            Button("끄기") { service.turnOff() }
                .accessibilityIdentifier(ScreenReducingControl.menuOff)
        }
        // One click from the menu bar to another community desktop; choosing another switches to it (2026-11-07).
        if !service.communityDesktops.isEmpty {
            Menu("다른 Mac 열기") {
                ForEach(service.communityDesktops) { mac in
                    if mac.ready { Button(mac.name) { Task { await service.openCommunityDesktop(mac.id) } } }
                    else { Text("\(mac.name) · 아직 열 수 없음") }
                }
            }
        }
        // A Mac controller's session is in 「다른 Mac에서 이 Mac 보기」 below.
        if let session = service.session, session.peerClass == .phone {
            Divider()
            Text("보는 기기: \(session.deviceName)\(session.canControl ? "" : " (보기만)")")
            Button("연결 끊기 (\(EndSessionHotKey.label))") { service.disconnect() }
                .accessibilityIdentifier(ScreenReducingControl.menuDisconnect)
        } else if service.session == nil, let ended = service.lastEnded {
            Divider()
            Text(ended)
        }
        Divider()
        // Connecting a phone or tablet is one step from the menu bar icon (2026-12-21): it was 「고급」 › 「iPhone·iPad 직접 등록 ·
        // QR…」, three levels down. The same window as before; the 「고급」 entry stays for people who learned it.
        Button("휴대폰·태블릿 연결 (QR)…") { PanelWindows.showRegistration() }
            .disabled(!service.isOn || service.session != nil)
        if !service.isOn, !service.isWaiting { Text(CommunityApprovalGuide.phoneConnectNeedsOn) }
        Divider()
        // Everything a first-time person does not need, in one submenu (2026-11-07).
        Menu("고급") {
            if !service.unifiedReceivingRegistered, case .off = service.power {
                Button("직접 등록으로 켜기 (Touch ID)…") { Task { await service.turnOn() } }
            }
            Button("iPhone·iPad 직접 등록 · QR…") { PanelWindows.showRegistration() }
                .disabled(!service.isOn || service.session != nil)
            if service.offersCommunityInvite {
                Button("iPhone 커뮤니티 연결 확인 · QR…") { PanelWindows.showRegistration(community: true) }
                    .disabled(!service.isOn || service.session != nil)
            }
            Menu("등록된 기기 (\(service.devices.count))") {
                if service.devices.isEmpty { Text("없음") }
                ForEach(service.devices) { device in
                    // D11: a registration lasts until 「등록 해지」 here; no age ends it.
                    Menu("\(device.displayName) · \(device.model)") {
                        Text("등록 \(device.registeredAt.formatted(date: .abbreviated, time: .omitted))")
                        if let last = device.lastConnectedAt {
                            Text("마지막 연결 \(last.formatted(date: .abbreviated, time: .shortened))")
                        }
                        Text("해지할 때까지 유지")
                        Button("등록 해지") { service.revoke(device) }
                    }
                }
            }
            // The self-hosted relay's state, only where one is saved: 「꺼짐」 here read as if remote use were off.
            if service.internetRoute != nil { Text(service.internetConnection.label) }
            Menu("이전 직접 등록 관리") {ControllerMenuSection(service: service)}
            Divider()
            if ScreenRecordingPermission.current == .granted {
                Text("화면 기록 권한: 허용됨")
            } else {
                Button("화면 기록 권한 허용하기…") {
                    ScreenRecordingPermission.request()
                    Self.openSettings("Privacy_ScreenCapture")
                }
            }
            if InputInjector.canPostEvents {
                Text("손쉬운 사용 권한: 허용됨")
            } else {
                Button("손쉬운 사용 권한 허용하기 (조작에 필요)…") {
                    InputInjector.request()
                    Self.openSettings("Privacy_Accessibility")
                }
            }
            if LocalInputMonitor.isAllowed {
                Text("Mac 입력 우선 보호: 준비됨")
            } else {
                Button("Mac 입력 우선 보호 허용하기…") {
                    LocalInputMonitor.request()
                    Self.openSettings("Privacy_ListenEvent")
                }
            }
        }
        if let problem = service.problem {
            Divider()
            Text(problem)
        }
        Divider()
        LoginItemToggle(service: service)
        // While kept on (SR-27), 「끄고 끝내기」 is the default and lets it go; 「켜 둔 채 끝내기」 says it turns on again.
        let quit = ControllerSectionModel(service.controllerSectionState()).quit
        Button(quit.primaryTitle) { Self.quit(service, keepingOn: false) }
        if let keeping = quit.keepingOnTitle {
            Button(keeping) { Self.quit(service, keepingOn: true) }
        }
    }

    /// Lets go of held input at once, then gives the phone up to a second to hear why before quitting.
    static func quit(_ service: ScreenService, keepingOn: Bool) {
        Task {
            await service.quit(keepingOn: keepingOn)
            NSApp.terminate(nil)
        }
    }

    static func openSettings(_ anchor: String) {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?\(anchor)") { NSWorkspace.shared.open(url) }
    }
}

/// How the menu and the status window say why screen control is on but not listening (결정 4).
struct NetworkText {
    let title: String
    let detail: String
    let canApprove: Bool

    init(_ waiting: ScreenService.Waiting) {
        switch waiting {
        case .noNetwork:
            title = "켜짐 · 네트워크 없음"
            detail = "Wi‑Fi나 유선 네트워크에 연결되어 있지 않습니다. 승인된 네트워크에 연결되면 다시 연결을 받습니다."
            canApprove = false
        case .unidentified(let label):
            title = "켜짐 · 네트워크 확인 중 (\(label))"
            detail = "이 네트워크의 공유기를 아직 확인하지 못해 연결을 받지 않습니다. 잠시 뒤 다시 확인합니다."
            canApprove = false
        case .noRouter(let label):
            title = "켜짐 · 화면 제어에 쓸 수 없는 네트워크 (\(label))"
            detail = "이 네트워크에는 구별할 공유기가 없어 승인할 수 없고, 화면 제어에 쓸 수 없습니다. 승인된 네트워크에 연결되면 다시 연결을 받습니다."
            canApprove = false
        case .unapproved(let label):
            title = "승인되지 않은 네트워크 (\(label))"
            detail = "승인된 네트워크에서만 연결을 받습니다. 이 네트워크에서도 쓰려면 승인하세요."
            canApprove = true
        case .notKept(let label):
            title = "켜짐 · 켜 두기에 저장하지 않은 네트워크 (\(label))"
            detail = "저장하지 않은 네트워크라 받지 않습니다. 저장한 네트워크에 연결되면 다시 연결을 받습니다. 여기서 쓰려면 끈 뒤 이 Mac에서 다시 켜세요."
            canApprove = false
        }
    }
}

/// The approved networks with 「지우기」. Removing never asks for Touch ID: it only narrows where the Mac listens.
struct ApprovedNetworksMenu: View {
    let service: ScreenService

    var body: some View {
        Menu("승인된 네트워크 (\(service.networks.count)/\(NetworkApproval.limit))") {
            if service.networks.isEmpty { Text("없음 · 켤 때 지금 네트워크를 함께 승인합니다") }
            ForEach(service.networks) { network in
                Menu(network.label + (service.listeningNetwork?.id == network.id ? " · 지금 연결을 받는 곳" : "")) {
                    Text("승인 \(network.approvedAt.formatted(date: .abbreviated, time: .omitted))")
                    Button("목록에서 지우기") { service.removeNetwork(network) }
                }
            }
        }
    }
}

/// 「로그인할 때 열기」: the service reads the system's setting again on every status tick, so an approval made in
/// System Settings shows here without reopening the menu.
struct LoginItemToggle: View {
    let service: ScreenService

    var body: some View {
        Toggle("로그인할 때 자동으로 열기", isOn: Binding(get: { service.loginItem != .off }, set: { service.setLoginItem($0) }))
        if service.loginItem == .approval {
            Button("로그인 항목 허용하기…") { SMAppService.openSystemSettingsLoginItems() }
        }
    }
}

/// The same switches as the menu, in a window: what the main app's 「AgentsToZ Screen 열기」 shows.
struct StatusPanel: View {
    let service: ScreenService
    @State private var relayEndpoint = ""
    @State private var relayShown = false   // 「고급 · 자체 중계 서버」 is folded until opened or a relay is saved
    @State private var permissions = 0   // read again when the window comes back to the front
    @State private var renaming: String?   // the device whose name is being edited
    @State private var newName = ""
    @State private var renameProblem: String?
    @FocusState private var nameFieldFocused: Bool

    private func saveName(_ device: RegisteredDevice) {
        renameProblem = service.rename(device, to: newName)
        if renameProblem == nil { renaming = nil }
    }

    /// Return turns on control or approves a network only while no name is being typed: Return in the name field
    /// saves the name and must never open a Touch ID prompt.
    private var touchIDReturnKey: KeyboardShortcut? { renaming == nil ? .defaultAction : nil }

    /// One status line, one button and at most one next sentence for this Mac (2026-11-07, the person: 「이런것도 너무
    /// 지저분하고 복잡한거 보이지?」). The same service calls as before; only what the person reads first changed.
    @ViewBuilder private var receivingSection: some View {
        if service.unifiedReceivingRegistered {
            switch service.power {
            case .off(let reason):
                Label("이 Mac · 원격 허용 꺼짐", systemImage: "display.and.arrow.down").font(.headline)
                if service.offersTrustedCommunityTurnOn {
                    // Revision 5: one owner confirmation here keeps it on until 끄기, and Screen opens at login to keep it.
                    Button("원격 허용 켜기") {
                        Task {
                            let first = !service.keepsTrustedReceiving
                            if await service.allowTrustedReceiving(), first { service.openAtLoginForKeptReceiving() }
                        }
                    }
                    .disabled(!service.canTurnOnFromTrustedCommunity)
                    if !service.keepsTrustedReceiving {
                        Text("한 번 확인하면 끌 때까지 재시작 뒤에도 켜져 있습니다. 메뉴 막대의 화면 아이콘에서 언제든 끌 수 있습니다.")
                            .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                } else { HardwareButton(title: "원격 허용 켜기") { click in Task { await service.turnOnFromCommunity(click: click) } } }
                if let sentence = reason ?? service.trustedCommunityTurnOnNotice { Text(sentence).font(.callout).foregroundStyle(.secondary) }
            default:
                powerState
                // 2026-11-08: 3호 looked 「켜짐」 while every Mac request was closed before the key exchange, because the
                // safety channel was not confirmed. Green alone must not mean another device can connect.
                // 2026-11-08: a Screen built without a phone-alert relay says so instead of sending the person to 「알림 받기」.
                if !service.unifiedSafetyOpen {
                    Label(service.unifiedSafetyLine, systemImage: "exclamationmark.triangle")
                        .font(.caption).foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
                } else if !service.unifiedSafetyReady {
                    // 2026-11-08: this Mac's own QR phone watches it; no management phone is needed for that.
                    Text(CommunityApprovalGuide.phoneWatchingLine)
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
                if service.keepsTrustedReceiving {
                    Text("끌 때까지 켜 둡니다. 재시작·업데이트 뒤에도 다시 켜집니다.").font(.caption).foregroundStyle(.secondary)
                }
            }
            if service.communityEntered, !service.communityEntryComplete {
                Text("일부 기능이 빠졌습니다. 「커뮤니티 등록·권한…」에서 「모든 기능으로 등록 요청」을 누르세요.").font(.caption).foregroundStyle(.secondary)
            }
        } else if case .off = service.power {
            if service.communityEntered {
                Label("이 Mac · 원격 허용 승인 안 됨", systemImage: "display.and.arrow.down").font(.headline)
                Button("모든 기능으로 등록 요청…") { Task { await service.openCommunityApprovals() } }
                Text("다른 Mac은 아래에서 엽니다. 이 Mac도 다른 기기에서 열려면 Viewer에서 「모든 기능으로 등록 요청」을 한 번 승인받으세요.")
                    .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            } else {
                // Unknown is not 「not enrolled」: the Viewer holds the registration and this window has not heard from it yet.
                Label("이 Mac · 커뮤니티 상태 확인 전", systemImage: "person.3").font(.headline)
                Button("커뮤니티 열기…") { Task { await service.openCommunityApprovals() } }
                Text("처음이면 Viewer에서 「모든 기능으로 등록 요청」을 누르고 관리 기기에서 한 번 승인하면 끝납니다.")
                    .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        } else { powerState }
        if service.needsTrustedInputOwnerConfirmation {
            Button("입력 보류 · 계정 소유자 확인…") { Task { await service.confirmTrustedInputOwner() } }
            Text("보기는 계속됩니다. 일반 연결마다 다시 묻지 않습니다.").font(.caption).foregroundStyle(.secondary)
        } else if let notice = service.inputProtectionNotice { Text(notice).font(.caption).foregroundStyle(.secondary) }
        if let session = service.session, session.peerClass == .phone {
            Divider()
            Text("보는 기기: \(session.deviceName)\(session.canControl ? "" : " (보기만)")")
            Button("연결 끊기") { service.disconnect() }
                .accessibilityIdentifier(ScreenReducingControl.statusDisconnect)
            Text("Mac 키보드에서 \(EndSessionHotKey.label)를 눌러도 바로 끊깁니다.").font(.caption).foregroundStyle(.secondary)
        } else if service.session == nil, let ended = service.lastEnded {
            Text(ended).font(.caption).foregroundStyle(.secondary)
        }
    }
    /// Starting, on and waiting read the same whichever registration turned receiving on.
    @ViewBuilder private var powerState: some View {
        switch service.power {
        case .off:
            Label("이 Mac · 원격 허용 꺼짐", systemImage: "display.and.arrow.down").font(.headline)
        case .starting:
            Label("이 Mac · 켜는 중…", systemImage: "hourglass").font(.headline)
        case .on(let address):
            Label("이 Mac · 원격 허용 켜짐", systemImage: "display").foregroundStyle(.green).font(.headline)
            Button("끄기") { service.turnOff() }
                .accessibilityIdentifier(ScreenReducingControl.statusOff)
            Text(service.listeningNetwork.map { "\($0.label) · \(address)" } ?? address).font(.caption).foregroundStyle(.secondary)
        case .waiting(let waiting):
            let text = NetworkText(waiting)
            Label(text.title, systemImage: "wifi.exclamationmark").foregroundStyle(.orange).font(.headline)
            HStack {
                if text.canApprove {
                    Button("이 네트워크 승인 (Touch ID)") { Task { await service.approveCurrentNetwork() } }
                        .keyboardShortcut(touchIDReturnKey)
                }
                Button("끄기") { service.turnOff() }
                    .accessibilityIdentifier(ScreenReducingControl.statusOff)
            }
            Text(text.detail).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
    }

    var body: some View {
        ScrollView {
        VStack(alignment: .leading, spacing: 14) {
            Text("Mac 연결").font(.title2.bold())
            if let offer = service.communityAnchorOffer {
                // Phase 1 C3: only a runtime Screen whose record waits for Screen's own confirmation shows this. It writes
                // Screen's pin and nothing else; remote allow stays as it is.
                GroupBox {
                    VStack(alignment: .leading, spacing: 6) {
                        Label("내 커뮤니티 연결 확인", systemImage: "checkmark.shield").font(.headline)
                        Text("커뮤니티 \(offer.host) · 확인 코드 \(offer.fingerprint)").font(.callout.monospaced()).textSelection(.enabled)
                        Text("헬프데스크에 보이는 확인 코드와 같을 때만 누르세요. 원격 허용은 켜지지 않습니다.")
                            .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                        Button("내 커뮤니티 연결 확인") { Task { await service.confirmCommunityAnchor() } }
                            .disabled(service.communityAnchorConfirming)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            if let notice = service.communityAnchorNotice {
                Text(notice).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            GroupBox {
                VStack(alignment: .leading, spacing: 8) { receivingSection }
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            // 2026-12-21: connecting a phone or tablet is one plainly named button here, above 「고급」, opening the same QR window
            // as before. The registered devices, their switches and 「등록 해지」 stay in 「고급」 › 「iPhone·iPad 직접 등록 · QR」.
            GroupBox {
                VStack(alignment: .leading, spacing: 6) {
                    Label("휴대폰·태블릿", systemImage: "iphone").font(.headline)
                    Button("휴대폰·태블릿 연결 (QR)…") { PanelWindows.showRegistration() }
                        .disabled(!service.isOn || service.session != nil)
                    Text(CommunityApprovalGuide.phoneConnectCaption(isOn: service.isOn, isWaiting: service.isWaiting, connected: service.session != nil,
                                                            turnOnAbove: service.unifiedReceivingRegistered))
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            GroupBox {
                ScreenMacConnectionHub(snapshot: .init(notice: service.communityDesktopNotice,
                    macs: service.communityDesktops.map { .init(id: $0.id, name: $0.name, ready: $0.ready, hint: $0.hint) }),
                    actions: .init(registration: { Task { await service.openCommunityApprovals() } },
                                   reload: { Task { await service.prepareCommunityDesktopList() } },
                                   open: { id in Task { await service.openCommunityDesktop(id) } }))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
            // Everything a first-time person does not need, folded once (it was five separate folded rows).
            DisclosureGroup("고급") {
            VStack(alignment: .leading, spacing: 10) {
            DisclosureGroup("iPhone·iPad 직접 등록 · QR") {
                VStack(alignment: .leading, spacing: 8) {
                    Text("이 Mac에 QR로 등록한 모바일 \(service.devices.count)대 · 현재 연결 \(service.session?.peerClass == .phone ? 1 : 0)대")
                    if !service.unifiedReceivingRegistered, case .off = service.power {
                        Button("직접 등록으로 켜기 (Touch ID)") { Task { await service.turnOn() } }.keyboardShortcut(touchIDReturnKey)
                    }
                    Button("이 Mac의 QR 열기…") { PanelWindows.showRegistration() }
                        .disabled(!service.isOn || service.session != nil)
                    if service.offersCommunityInvite {
                        Button("iPhone 커뮤니티 연결 확인 · QR…") { PanelWindows.showRegistration(community: true) }
                            .disabled(!service.isOn || service.session != nil)
                    }
                    Text(service.isOn ? "기기마다 한 번, 이 Mac 앞에서 QR을 찍고 Touch ID로 승인합니다."
                         : service.isWaiting ? "기기 등록은 Mac 화면 제어를 켠 뒤에 합니다."
                         : "기기 등록은 화면 제어를 켠 뒤에 합니다.")
                        .font(.callout).foregroundStyle(.secondary)
                    if !service.devices.isEmpty {
                        Divider()
                        ForEach(service.devices) { device in
                            VStack(alignment: .leading, spacing: 4) {
                                HStack(alignment: .top) {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text("\(device.displayName) · \(device.model)")
                                        if device.alias != nil {
                                            Text("등록 이름: \(device.name)").font(.caption).foregroundStyle(.secondary)
                                        }
                                        if service.session?.deviceID == device.id {
                                            Text("현재 연결 중").font(.caption).foregroundStyle(.green)
                                        }
                                    }
                                    Spacer()
                                    if renaming != device.id {
                                        Button("이름 변경") { renaming = device.id; newName = device.displayName; renameProblem = nil }
                                            .accessibilityLabel("\(device.displayName) 이름 변경")
                                    }
                                    Button("등록 해지", role: .destructive) {
                                        service.revoke(device)
                                    }
                                    .accessibilityLabel("\(device.displayName) 등록 해지")
                                }
                                if renaming == device.id {
                                    HStack {
                                        TextField("이 Mac에서 부를 이름", text: $newName)
                                            .textFieldStyle(.roundedBorder)
                                            .focused($nameFieldFocused)
                                            .onAppear { nameFieldFocused = true }
                                            .onSubmit { saveName(device) }
                                        Button("저장") { saveName(device) }
                                        Button("취소") { renaming = nil; renameProblem = nil }
                                    }
                                    Text(renameProblem ?? "이 Mac에서만 바뀝니다. 비우면 기기가 등록한 이름으로 돌아갑니다.")
                                        .font(.caption).foregroundStyle(renameProblem == nil ? Color.secondary : Color.red)
                                }
                                Text("등록 \(device.registeredAt.formatted(date: .abbreviated, time: .shortened))")
                                    .font(.caption).foregroundStyle(.secondary)
                                if let last = device.lastConnectedAt {
                                    Text("마지막 연결 \(last.formatted(date: .abbreviated, time: .shortened))")
                                        .font(.caption).foregroundStyle(.secondary)
                                }
                                WorkroomSwitchRow(service: service, device: device)
                            }
                            .padding(.vertical, 4)
                        }
                        Text(ScreenWorkroomText.switchCaption)
                            .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                        if let notice = service.workroomNotice {
                            Text(notice).font(.caption).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
                        }
                        Text("iPad 목록에서 지운 기기도 Mac 등록은 남습니다. 쓰지 않는 등록을 여기서 해지하면 다시 연결할 수 없습니다. 현재 연결 중인 기기를 해지하면 즉시 끊깁니다.")
                            .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            DisclosureGroup("이 Mac의 입력 보류 해제 위임") {
                VStack(alignment:.leading,spacing:8) {
                    Text(service.ownerDelegationNotice).font(.caption)
                    Text("최초 기능 계획에 별도 선택하면 같은 관리 승인 한 번으로 준비합니다. 실제 해제는 다른 현재 승인 Mac의 요청별 생체 확인이며 대상 OS 인증을 대신하지 않습니다.").font(.caption)
                    Button("위임 등록·관리 열기…"){Task{await service.openCommunityApprovals()}}
                    Button("이 Mac의 위임 끄기"){Task{await service.disableOwnerDelegation()}}
                }.frame(maxWidth:.infinity,alignment:.leading)
            }
            DisclosureGroup("이전 직접 등록 관리") {ControllerStatusSection(service: service)}
            DisclosureGroup("모바일 직접 연결 · 중계 설정") {
                VStack(alignment: .leading, spacing: 8) {
                    // One listener (TCP 52741) serves both: near-field directly, and Cloudflare's private tunnel from outside.
                    Text("연결 — 근거리·인터넷(Cloudflare)").font(.headline)
                    Text("가까이에서는 두 기기의 Wi‑Fi를 켜면 직접 연결합니다. 같은 공유기에 연결할 필요는 없습니다.")
                        .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    Text("밖(LTE 등)에서는 Cloudflare 사설망으로 같은 연결에 닿습니다. 터널을 준비한 뒤 아이폰·아이패드에서 이 Mac을 길게 눌러 「사설망 연결 설정…」을 저장하세요.")
                        .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    // The self-hosted WSS relay (NEARBY-INTERNET.md) still works as before, but none is deployed and
                    // Cloudflare covers remote use, so it stays folded. A saved relay or its notice opens it, and the
                    // folded title says 「설정됨」, so a Mac that uses one never loses sight of it.
                    DisclosureGroup(isExpanded: $relayShown) {
                        VStack(alignment: .leading, spacing: 8) {
                            if let route = service.internetRoute {
                                Label(service.internetConnection.label, systemImage: "network")
                                Text(route.endpoint.host ?? "").font(.caption).foregroundStyle(.secondary)
                                Button("자체 중계 끄기") { service.disableInternet() }
                            } else {
                                TextField("wss://중계서버/screen-relay", text: $relayEndpoint)
                                Button("자체 중계 켜기 (Touch ID)") { Task { await service.enableInternet(endpointText: relayEndpoint) } }
                                    .disabled(!service.isOn || relayEndpoint.isEmpty)
                                Text("직접 운영하는 중계 서버가 있을 때만 씁니다. 켠 뒤 새 QR로 기기를 다시 등록하세요.")
                                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                            }
                            if let notice = service.internetNotice {
                                Text(notice).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        .padding(.top, 4)
                    } label: {
                        Text(service.internetRoute == nil ? "고급 · 자체 중계 서버" : "고급 · 자체 중계 서버 · 설정됨")
                    }
                    .onChange(of: service.internetRoute != nil, initial: true) { _, saved in if saved { relayShown = true } }
                    .onChange(of: service.internetNotice, initial: true) { _, notice in if notice != nil { relayShown = true } }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            DisclosureGroup("화면 공유 권한 · 자동 열기") {
                VStack(alignment: .leading, spacing: 8) {
                    let _ = permissions
                    if ScreenRecordingPermission.current == .granted {
                        Label("화면 기록 권한: 허용됨", systemImage: "checkmark.circle")
                    } else {
                        Button("화면 기록 권한 허용하기…") {
                            ScreenRecordingPermission.request()
                            ScreenMenu.openSettings("Privacy_ScreenCapture")
                        }
                    }
                    if InputInjector.canPostEvents {
                        Label("손쉬운 사용 권한: 허용됨", systemImage: "checkmark.circle")
                    } else {
                        Button("손쉬운 사용 권한 허용하기 (조작에 필요)…") {
                            InputInjector.request()
                            ScreenMenu.openSettings("Privacy_Accessibility")
                        }
                    }
                    if LocalInputMonitor.isAllowed {
                        Label("Mac 입력 우선 보호: 준비됨", systemImage: "checkmark.circle")
                    } else {
                        Button("Mac 입력 우선 보호 허용하기…") {
                            LocalInputMonitor.request()
                            ScreenMenu.openSettings("Privacy_ListenEvent")
                        }
                        Text("Mac의 실제 키·마우스 조작을 감지해 원격 입력을 멈춥니다. 입력 내용은 저장하지 않습니다.")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    LoginItemToggle(service: service)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            }
            .padding(.top, 6)
            }
            if let problem = service.problem { Text(problem).font(.callout).foregroundStyle(.red) }
            Text("메뉴 막대의 화면 아이콘에서 언제든 다시 열고 끌 수 있습니다.")
                .font(.caption).foregroundStyle(.secondary)
        }
        .padding(20)
        }
        .frame(width: 520, height: 740)
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didBecomeKeyNotification)) { _ in
            permissions += 1
            service.publishStatus()
            // The Mac list below catches up when the window comes to the front, stale-OK only (2026-11-09).
            Task { await service.refreshCommunityDesktopsIfStale() }
        }
        // The list is what this window is for: fetch it once when it opens empty (the Viewer stays in the background).
        .task { if service.communityDesktops.isEmpty { await service.prepareCommunityDesktopList() } }
    }
}

struct RegistrationPanel: View {
    let service: ScreenService
    let dismiss: () -> Void

    var body: some View {
        VStack(spacing: 16) {
            switch service.registration {
            case .showing(let invite, let until):
                // Wrapped, never cut: the window takes its height from this view, and a Text without a fixed vertical
                // size was laid out on one line and ended in 「…」 (2026-11-01).
                if service.communityInvite == nil {
                    Text("iPhone·iPad 카메라나 AgentsToZ 앱 홈의 「QR 스캔」으로 이 QR을 찍으세요.")
                        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                    Text("카메라에 「사용 가능한 데이터가 없음」이 뜨면 iPhone·iPad의 AgentsToZ 앱을 업데이트하거나 앱 안의 스캐너로 찍으세요.")
                        .font(.caption).foregroundStyle(.secondary)
                        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                } else {
                    Text("iPhone에서 이 Mac의 승인된 인터넷 워크룸을 여세요. 「내 커뮤니티 등록 → 커뮤니티 등록 QR 스캔」에서 이 QR을 찍으세요.")
                        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                }
                communityDetails
                if let image = Self.qrImage(service.communityInvite?.text ?? invite.text) {
                    Image(nsImage: image).interpolation(.none).resizable().frame(width: 260, height: 260)
                }
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    Text("\(max(0, Int(until.timeIntervalSince(context.date))))초 뒤 닫힘 · QR 하나에 기기 하나")
                        .font(.caption).foregroundStyle(.secondary)
                }
                Button("취소") { service.cancelRegistration(); dismiss() }
            case .confirming(let name, let model, let sas):
                Text("‘\(name)’ (\(model))이 등록을 요청했습니다.").font(.headline)
                Text(sas.prefix(3) + " " + sas.suffix(3)).font(.system(size: 44, weight: .semibold, design: .monospaced))
                Text("기기 화면의 숫자와 같을 때만 승인하세요. 다르면 거절하세요.")
                    .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                if service.communityInvite != nil {
                    communityDetails
                    Text("이 확인은 iPhone에 커뮤니티의 주소와 확인 키를 전달합니다.").font(.callout)
                } else {
                    Label(ScreenWorkroomText.approvalLine, systemImage: "terminal")
                        .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    if service.communityEntered {
                        // On by default (2026-11-08): the QR phone becomes this Mac's safety watch for Cloudflare connections.
                        // A build without a phone-alert relay does not promise the watch it cannot give.
                        Label(CommunityApprovalGuide.qrApprovalLine(phoneWatchAvailable: service.phoneWatchAvailable),
                              systemImage: service.phoneWatchAvailable ? "bell.badge" : "bell.slash")
                            .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                }
                HStack {
                    Button("거절", role: .destructive) { Task { await service.refusePending() } }
                    Button("승인 (Touch ID)") { Task { await service.approvePending() } }.keyboardShortcut(.defaultAction)
                }
            case .finished(let message):
                Text(message).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                Button("닫기") { service.cancelRegistration(); dismiss() }
            case nil:
                if service.isOn || service.power == .starting {
                    ProgressView()
                } else if service.isWaiting {
                    Text("기기 등록은 Mac 화면 제어를 켠 뒤에 합니다. 이 Mac이 승인된 네트워크에 연결되면 다시 시작해 주세요.")
                        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                    Button("닫기") { dismiss() }
                } else {
                    Text("먼저 메뉴 막대에서 화면 제어를 켜 주세요.")
                    Button("닫기") { dismiss() }
                }
            }
        }
        .padding(24)
        .frame(width: 380)
    }

    @ViewBuilder private var communityDetails: some View {
        if let anchor = service.proposedCommunity {
            Text(anchor.origin).font(.headline)
            Text(ScreenCommunityTrustAnchor.fingerprint(digest: ScreenCommunityTrustAnchor.digest(anchor)) ?? "")
                .font(.system(.callout, design: .monospaced))
        }
    }

    /// The QR as crisp pixels; shown on this screen only.
    static func qrImage(_ text: String) -> NSImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage,
              let cgImage = CIContext().createCGImage(output, from: output.extent) else { return nil }
        return NSImage(cgImage: cgImage, size: output.extent.size)
    }
}
/// 「워크룸에도 쓰기」 for one registered phone (docs/claude/screen-workroom.md, decision 2). On by default. 끄기 asks nothing
/// and ends every Workroom session of this Mac; 다시 켜기 is a `HardwareButton`, so the service hears whether a person at this
/// Mac clicked it, and then asks for Touch ID or a paired Watch (never the password).
struct WorkroomSwitchRow: View {
    let service: ScreenService
    let device: RegisteredDevice

    var body: some View {
        let enabled = service.workroomEnabled(device)
        HStack(alignment: .firstTextBaseline) {
            Text("\(ScreenWorkroomText.switchTitle): \(enabled == true ? ScreenWorkroomText.on : enabled == false ? ScreenWorkroomText.off : ScreenWorkroomText.unknown)")
                .font(.caption).foregroundStyle(enabled == true ? Color.primary : Color.secondary)
            Spacer()
            if enabled == false {
                HardwareButton(title: ScreenWorkroomText.turnOn) { click in
                    Task { await service.enableWorkroom(device, click: click) }
                }
                .fixedSize()
                .accessibilityLabel("\(device.displayName) \(ScreenWorkroomText.switchTitle) \(ScreenWorkroomText.turnOn)")
            } else {
                Button(ScreenWorkroomText.turnOff) { service.disableWorkroom(device) }
                    .accessibilityLabel("\(device.displayName) \(ScreenWorkroomText.switchTitle) \(ScreenWorkroomText.turnOff)")
                    .accessibilityIdentifier(ScreenReducingControl.workroomOff(deviceID: device.id))
            }
        }
    }
}
#endif
