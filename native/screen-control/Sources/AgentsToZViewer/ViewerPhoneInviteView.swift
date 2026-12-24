#if os(macOS)
import AppKit
import ScreenControlCore

@MainActor final class ViewerPhoneInviteView: NSStackView {
    private let note = NSTextField(wrappingLabelWithString: "이 Mac에서 한 번 승인하면 휴대폰 한 대가 들어올 수 있습니다.")
    private let image = NSImageView()
    private lazy var firstAdmin = HumanButton(title: Self.adminTitle(false)) { [weak self] _ in
        self?.toggleFirstAdmin()
    }
    private lazy var create = HumanButton(title: "휴대폰 연결 QR 보이기") { [weak self] proof in self?.showCode(proof) }
    private weak var account: ViewerCommunityAccount?
    private var task: Task<Void, Never>?
    private var displayTask: Task<Void, Never>?
    private var checking = false
    private var allowsAdmin = false
    var hasActiveRequest: Bool { task != nil || displayTask != nil }

    private static func adminTitle(_ allowed: Bool) -> String {
        "첫 휴대폰 관리 역할 선택: \(allowed ? "허용" : "꺼짐")"
    }

    private func toggleFirstAdmin() {
        allowsAdmin.toggle()
        firstAdmin.title = Self.adminTitle(allowsAdmin)
        firstAdmin.setAccessibilityValue(allowsAdmin ? "선택됨" : "선택 안 됨")
    }

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        orientation = .vertical; alignment = .leading; spacing = 8
        addArrangedSubview(firstAdmin); addArrangedSubview(create); addArrangedSubview(note); addArrangedSubview(image)
        firstAdmin.setAccessibilityValue("선택 안 됨")
        image.widthAnchor.constraint(equalToConstant: 240).isActive = true
        image.heightAnchor.constraint(equalToConstant: 240).isActive = true
        image.imageScaling = .scaleProportionallyUpOrDown
        image.setAccessibilityLabel("휴대폰 한 대를 연결하는 QR 코드")
        image.isHidden = true
    }
    @available(*, unavailable) required init(coder: NSCoder) { fatalError("not used") }

    func render(_ account: ViewerCommunityAccount) {
        self.account = account
        isHidden = !account.phoneInviteServiceReady
        if isHidden { clear() }
        create.isEnabled = account.canApprovePhoneInvite && !hasActiveRequest
        firstAdmin.isEnabled = create.isEnabled
    }
    func clear() {
        task?.cancel(); task = nil; checking = false
        displayTask?.cancel(); displayTask = nil
        image.image = nil; image.isHidden = true
    }

    func present(_ invite: CommunityPhoneInvite) throws {
        guard let account, account.certificate?.member.admin == true, account.canPerformBiometricApproval,
              let authority = ScreenCommunityAuthority.configured else { throw ScreenCommunityError.notConfigured }
        let approval = try invite.verify(authority: authority)
        let cgImage = try invite.qrCodeImage()
        displayTask?.cancel()
        image.image = NSImage(cgImage: cgImage, size: .init(width: cgImage.width, height: cgImage.height)); image.isHidden = false
        note.stringValue = "iPhone의 AgentsToZ 앱에서 QR을 스캔하세요. 한 대만 등록할 수 있고 2분 뒤 만료됩니다."
        displayTask = Task { [weak self, weak account] in
            while !Task.isCancelled, Int64(Date().timeIntervalSince1970 * 1000) < approval.expiresAt {
                do { try await Task.sleep(for: .seconds(3)) } catch { return }
                await account?.refreshJoinNotices(force: true)
            }
            guard !Task.isCancelled else { return }
            self?.image.image = nil; self?.image.isHidden = true
            self?.note.stringValue = "QR 표시가 끝났습니다. 새 기기는 아래 커뮤니티 가입 기록에서 확인하세요."
            self?.displayTask = nil
            if let account { self?.render(account) }
        }
    }

    private func showCode(_ proof: HumanProof) {
        guard let account, !hasActiveRequest else { return }
        let firstPhoneAdmin = allowsAdmin
        checking = true; create.isEnabled = false; firstAdmin.isEnabled = false; note.stringValue = "휴대폰 연결을 승인하는 중…"
        task = Task { [weak self, weak account] in
            guard let self, let account else { return }
            defer { if !Task.isCancelled { task = nil; checking = false; render(account) } }
            do {
                let invite = try await account.approvePhoneInvite(proof, firstPhoneAdmin: firstPhoneAdmin)
                guard !Task.isCancelled, checking else { return }
                try present(invite)
            } catch {
                if !Task.isCancelled { note.stringValue = ViewerCommunityAccount.describe(error) }
            }
        }
    }
}
#endif
