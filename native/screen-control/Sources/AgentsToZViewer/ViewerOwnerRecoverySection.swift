#if os(macOS)
import AppKit
import ScreenControlCore

/// Bounded, presentation-only controls. Only the explicit enable/approve handlers request a protected-key signature.
@MainActor final class ViewerOwnerRecoverySection:ViewerCommunityStableBody {
    func render(_ account:ViewerCommunityAccount, targetEnrollmentID: String? = nil,
                canAct: @escaping @MainActor () -> Bool = { true }) {
        guard let owner=account.ownerRecovery else {return}
        let targets = owner.targets.filter { targetEnrollmentID == nil || $0.body.enrollmentId == targetEnrollmentID }
        let records = owner.records.filter {
            targetEnrollmentID == nil ||
                ($0.body.targetEnrollmentId == targetEnrollmentID && $0.body.sourceEnrollmentId == owner.own?.body.enrollmentId)
        }
        let status = targetEnrollmentID == nil || targetEnrollmentID == owner.statusTargetEnrollmentID ? owner.status : ""
        let key=[account.registrationKeyPolicy.rawValue,status,String(owner.busy),String(account.busy),String(canAct()),String(describing:owner.targetEnabled),owner.targetStatus?.delegation.map{String($0.body.revision)} ?? "",records.map{$0.reviewBinding}.joined(separator:"|"),targets.map{$0.body.enrollmentId+$0.body.name}.joined(separator:"|"),owner.own?.body.enrollmentId ?? ""].joined(separator:"\n")
        guard beginUpdate(key:key) else {return}
        if targetEnrollmentID == nil {
            let title=NSTextField(labelWithString:"다른 승인 Mac에서 입력 보류 해제");title.font = .boldSystemFont(ofSize:14);addArrangedSubview(title)
            let scope=NSTextField(wrappingLabelWithString:"이 Mac의 명시 위임이 있을 때만 사용합니다. 다른 현재 승인 Mac에서 요청마다 생체 확인하며, Screen 켜기·수신 보류·OS 권한·등록 관리 권한은 대신 승인하지 않습니다.");addArrangedSubview(scope)
        }
        if !status.isEmpty { addArrangedSubview(NSTextField(wrappingLabelWithString: status)) }
        if targetEnrollmentID == nil, !account.canPerformBiometricApproval { addArrangedSubview(NSTextField(wrappingLabelWithString:"이 Mac은 macOS 소유자 인증 방식입니다. 다른 Mac의 입력 복구를 생체 승인하는 역할은 기존 생체 승인 기기에서 사용하세요. 이 Mac의 수신 위임 상태는 아래에서 확인합니다.")) }
        if targetEnrollmentID == nil, owner.targetStatus != nil {
            let text=owner.targetEnabled==true ? "이 Mac의 입력 보류 해제 위임 · 켜짐":"이 Mac의 입력 보류 해제 위임 · 별도 선택 필요"
            addArrangedSubview(NSTextField(labelWithString:text))
            if owner.targetEnabled != true {
                let enable=PresentationButton(title:"이 Mac의 위임 켜기 · 생체 확인…"){[weak account] in Task{await account?.enableInputDelegation()}}
                enable.isEnabled = account.canPerformBiometricApproval && !owner.busy && !account.busy;addArrangedSubview(enable)
            }
            let disable=PresentationButton(title:"이 Mac의 위임 끄기"){[weak account] in Task{await account?.disableInputDelegation()}}
            disable.isEnabled = !owner.busy && !account.busy;addArrangedSubview(disable)
        }
        if owner.own?.body.capabilities.contains(.screenView)==true,owner.own?.body.capabilities.contains(.desktopTrust)==true {
            for target in targets {
                let request=PresentationButton(title:"\(target.body.name) · 입력 보류 해제 요청"){[weak account] in
                    Task { await account?.requestInputRecovery(target.body.enrollmentId, whileCurrent: canAct) }
                }
                if targetEnrollmentID != nil { request.identifier = NSUserInterfaceItemIdentifier("viewer-input-recovery-request") }
                request.isEnabled = canAct() && account.canPerformBiometricApproval && !owner.busy && !account.busy;addArrangedSubview(request)
            }
        }
        for record in records {
            let b=record.body,name=targets.first(where:{$0.body.enrollmentId==b.targetEnrollmentId})?.body.name ?? "등록된 대상 Mac"
            let phase:String=switch b.state {case .waitingHost:"대상 상태 확인 대기";case .ready:"요청별 생체 승인 검토";case .approved:"승인 제출됨 · 실제 적용 대기";case .applied:"대상 Mac의 적용 영수증 확인";case .refused:"대상이 적용 거절";case .superseded:"대상 상태 변경 · 이전 승인 적용 안 함";case .expired:"요청 만료 · 자동 재실행 없음"}
            let info=NSTextField(wrappingLabelWithString:"\(name) · \(phase)\n입력 보류만 해제 · 만료 \(Date(timeIntervalSince1970:Double(b.expiresAt)/1000).formatted(date:.omitted,time:.standard))");addArrangedSubview(info)
            if b.state == .ready {
                let approve=PresentationButton(title:"생체 확인 후 ‘\(name)’ 입력 보류 해제 위임 승인…"){[weak account] in
                    Task { await account?.approveInputRecovery(b.requestId, whileCurrent: canAct) }
                }
                if targetEnrollmentID != nil { approve.identifier = NSUserInterfaceItemIdentifier("viewer-input-recovery-approve") }
                approve.isEnabled = canAct() && account.canPerformBiometricApproval && !owner.busy && !account.busy && b.expiresAt>Int64(Date().timeIntervalSince1970*1000);addArrangedSubview(approve)
            }
        }
        for text in arrangedSubviews.compactMap({$0 as? NSTextField}) {text.widthAnchor.constraint(equalTo:widthAnchor).isActive=true}
    }
}

/// Recovery for the Mac named by the open session. Reads the existing delegation workflow without opening registration.
@MainActor
final class ViewerInputRecoverySheet {
    let window: NSWindow
    private(set) weak var parent: NSWindow?
    private let account: ViewerCommunityAccount
    private let targetEnrollmentID: String
    private let section = ViewerOwnerRecoverySection()
    private let canAct: @MainActor () -> Bool
    private var isOpen = false
    var closed: () -> Void = {}

    init(account: ViewerCommunityAccount, targetEnrollmentID: String, targetName: String,
         canAct: @escaping @MainActor () -> Bool) {
        self.account = account
        self.targetEnrollmentID = targetEnrollmentID
        self.canAct = canAct
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 540, height: 310), styleMask: [.titled],
                          backing: .buffered, defer: false)
        window.title = "\(targetName) · 입력 보류 해제"
        window.isReleasedWhenClosed = false

        let guide = NSTextField(wrappingLabelWithString: "\(targetName)의 AgentsToZ Screen → 「Mac 연결」에서 ‘입력 보류 · 계정 소유자 확인…’을 누르세요. 대상 Mac에서 미리 위임을 켠 경우 이 창에서 해제를 요청하고 생체 인증으로 승인할 수 있습니다.")
        let refresh = PresentationButton(title: "위임 요청 상태 확인") { [weak self] in self?.refreshStatus() }
        let close = PresentationButton(title: "닫기") { [weak self] in self?.close() }
        guide.identifier = NSUserInterfaceItemIdentifier("viewer-input-recovery-guide")
        refresh.identifier = NSUserInterfaceItemIdentifier("viewer-input-recovery-status")
        close.identifier = NSUserInterfaceItemIdentifier("viewer-input-recovery-close")
        close.keyEquivalent = "\u{1b}"
        let buttons = NSStackView(views: [refresh, close])

        section.orientation = .vertical
        section.alignment = .leading
        section.spacing = 8
        let scroll = NSScrollView()
        scroll.hasVerticalScroller = true
        scroll.drawsBackground = false
        let document = FlippedView()
        scroll.documentView = document
        document.translatesAutoresizingMaskIntoConstraints = false
        section.translatesAutoresizingMaskIntoConstraints = false
        document.addSubview(section)
        NSLayoutConstraint.activate([
            document.widthAnchor.constraint(equalTo: scroll.contentView.widthAnchor),
            section.leadingAnchor.constraint(equalTo: document.leadingAnchor),
            section.trailingAnchor.constraint(equalTo: document.trailingAnchor, constant: -8),
            section.topAnchor.constraint(equalTo: document.topAnchor),
            section.bottomAnchor.constraint(equalTo: document.bottomAnchor),
        ])

        let column = ViewerFullWidthColumn(rows: [guide, scroll, buttons])
        column.spacing = 12
        column.edgeInsets = NSEdgeInsets(top: 16, left: 20, bottom: 16, right: 20)
        window.contentView = column
    }

    func begin(on parent: NSWindow) {
        self.parent = parent
        isOpen = true
        parent.beginSheet(window)
        render()
        refreshStatus()
    }

    func render() {
        guard isOpen else { return }
        section.render(account, targetEnrollmentID: targetEnrollmentID) { [weak self] in
            self.map { $0.isOpen && $0.canAct() } ?? false
        }
    }

    func close() {
        guard isOpen else { return }
        isOpen = false
        window.sheetParent?.endSheet(window)
        window.orderOut(nil)
        closed()
    }

    private func refreshStatus() {
        Task { [weak self] in
            guard let self, self.isOpen else { return }
            await self.account.refreshOwnerRecovery()
            self.render()
        }
    }
}
#endif
