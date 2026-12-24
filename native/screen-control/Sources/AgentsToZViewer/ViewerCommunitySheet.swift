#if os(macOS)
import AppKit
import ScreenControlCore

/// Opens from an ordinary presentation button. A staging request grants nothing; only the explicit owner action
/// below invokes a biometric signer. There is no session start/input path in this sheet.
@MainActor
final class ViewerCommunitySheet {
    let window: NSWindow
    private let account: ViewerCommunityAccount
    private let nameField = NSTextField(string: "")
    private let root = NSStackView()
    private let messageField = NSTextField(wrappingLabelWithString: "")
    private let statusTitle = NSTextField(labelWithString: "현재 등록 동작")
    private let queue = NSStackView()
    private let joins = NSStackView()
    private let phoneInvite = ViewerPhoneInviteView()
    private var joinsKey = ""
    private let ownerSection=ViewerOwnerRecoverySection()
    /// One status line, one next step, at most one primary action — above everything else (`ViewerCommunitySummary`).
    private let summaryLine = NSTextField(wrappingLabelWithString: "")
    private let summaryNext = NSTextField(wrappingLabelWithString: "")
    private let summaryAction = NSStackView()
    private var summaryKey = ""
    /// Every Mac sees the summary first; feature rows, name, key policy and delegation fold under 「자세히」 (an unregistered
    /// Mac too since 2026-11-06: on 1호 the request button was below the fold and the person could not find it).
    private var detailsExpanded = false
    private let body = ViewerCommunityStableBody()
    private var queueKey = ""
    private var controls: [(NSControl, () -> Bool)] = []
    private var confirmationButton: NSButton?
    private var localSetup: Task<Void, Never>?
    private func enabled(_ control: NSControl, when predicate: @escaping () -> Bool = { true }) {
        controls.append((control, predicate)); control.isEnabled = !account.presentationBusy && predicate()
    }
    var closed: () -> Void = {}
    init(account: ViewerCommunityAccount) {
        self.account = account
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 660, height: 620), styleMask: [.titled], backing: .buffered, defer: false)
        window.title = "AgentsToZ 커뮤니티 기기"
        window.isReleasedWhenClosed = false
        nameField.placeholderString = "예: 아젠투지 3호 (비워 두면 AgentsToZ 기기 이름, 없으면 Mac 이름 사용)"
        if let suggested = account.suggestedName() { nameField.stringValue = suggested }
        nameField.setAccessibilityLabel("커뮤니티에서 사용할 이 Mac 이름")
        root.orientation = .vertical; root.alignment = .leading; root.spacing = 12
        root.edgeInsets = NSEdgeInsets(top: 20, left: 20, bottom: 20, right: 20)
        let title = NSTextField(labelWithString: "커뮤니티에 한 번 등록하고 함께 연결")
        title.font = .boldSystemFont(ofSize: 18); root.addArrangedSubview(title)
        summaryLine.font = .boldSystemFont(ofSize: 15); summaryLine.identifier = NSUserInterfaceItemIdentifier("community-summary-line")
        summaryNext.identifier = NSUserInterfaceItemIdentifier("community-summary-next")
        summaryAction.orientation = .horizontal; summaryAction.spacing = 8
        for view in [summaryLine, summaryNext, summaryAction] as [NSView] { root.addArrangedSubview(view) }
        joins.orientation = .vertical; joins.alignment = .leading; joins.spacing = 8; joins.identifier = NSUserInterfaceItemIdentifier("community-join-notices")
        root.addArrangedSubview(phoneInvite)
        root.addArrangedSubview(joins)
        queue.orientation = .vertical; queue.alignment = .leading; queue.spacing = 8; root.addArrangedSubview(queue)
        ownerSection.orientation = .vertical;ownerSection.alignment = .leading;ownerSection.spacing=8;root.addArrangedSubview(ownerSection)
        body.orientation = .vertical; body.alignment = .leading; body.spacing = 12; root.addArrangedSubview(body)
        let refresh = PresentationButton(title: "등록 상태 새로 고침") { [weak account] in Task { await account?.refreshRegistration() } }
        let close = PresentationButton(title: "닫기") { [weak self] in self?.close() }; close.keyEquivalent = "\u{1b}"
        let scroll = NSScrollView(); scroll.hasVerticalScroller = true; scroll.drawsBackground = false
        scroll.identifier = NSUserInterfaceItemIdentifier("community-registration-scroll")
        let document = FlippedView(); document.translatesAutoresizingMaskIntoConstraints = false
        root.translatesAutoresizingMaskIntoConstraints = false; document.addSubview(root); scroll.documentView = document
        NSLayoutConstraint.activate([document.widthAnchor.constraint(equalTo: scroll.contentView.widthAnchor),
            root.leadingAnchor.constraint(equalTo: document.leadingAnchor), root.trailingAnchor.constraint(equalTo: document.trailingAnchor),
            root.topAnchor.constraint(equalTo: document.topAnchor), root.bottomAnchor.constraint(equalTo: document.bottomAnchor),
            body.widthAnchor.constraint(equalTo: root.widthAnchor, constant: -40), queue.widthAnchor.constraint(equalTo: root.widthAnchor, constant: -40),
            summaryLine.widthAnchor.constraint(equalTo: root.widthAnchor, constant: -40), summaryNext.widthAnchor.constraint(equalTo: root.widthAnchor, constant: -40),
            ownerSection.widthAnchor.constraint(equalTo:root.widthAnchor,constant:-40), joins.widthAnchor.constraint(equalTo: root.widthAnchor, constant: -40)])
        statusTitle.font = .boldSystemFont(ofSize: 11)
        messageField.identifier = NSUserInterfaceItemIdentifier("community-registration-feedback")
        messageField.setAccessibilityLabel("현재 등록 동작과 결과")
        let help = Self.authenticationHelpControls()
        let footer = NSStackView(views: [statusTitle, messageField, help.0, NSStackView(views: [help.1, refresh, close])])
        footer.orientation = .vertical; footer.alignment = .leading; footer.spacing = 8
        footer.identifier = NSUserInterfaceItemIdentifier("community-registration-status")
        let shell = NSView(); scroll.translatesAutoresizingMaskIntoConstraints = false; footer.translatesAutoresizingMaskIntoConstraints = false
        shell.addSubview(scroll); shell.addSubview(footer)
        NSLayoutConstraint.activate([
            scroll.leadingAnchor.constraint(equalTo: shell.leadingAnchor), scroll.trailingAnchor.constraint(equalTo: shell.trailingAnchor),
            scroll.topAnchor.constraint(equalTo: shell.topAnchor), scroll.bottomAnchor.constraint(equalTo: footer.topAnchor, constant: -8),
            footer.leadingAnchor.constraint(equalTo: shell.leadingAnchor, constant: 20), footer.trailingAnchor.constraint(equalTo: shell.trailingAnchor, constant: -20),
            footer.bottomAnchor.constraint(equalTo: shell.bottomAnchor, constant: -14), messageField.widthAnchor.constraint(equalTo: footer.widthAnchor),
            help.0.widthAnchor.constraint(equalTo: footer.widthAnchor)
        ])
        window.contentView = shell
        account.sheetChanged = { [weak self, weak account] in self?.render(); refresh.isEnabled = account?.presentationBusy != true }
        refresh.isEnabled = !account.presentationBusy
        render()
    }
    func begin(on parent: NSWindow) { parent.beginSheet(window) }
    func close() {
        localSetup?.cancel(); localSetup = nil
        phoneInvite.clear()
        account.cancelAdministratorAction()
        account.sheetChanged = {}
        window.sheetParent?.endSheet(window); window.orderOut(nil); closed()
    }
    private func render() {
        statusTitle.stringValue = account.presentationBusy ? "현재 등록 동작 · 처리 중…" : "현재 등록 동작"
        messageField.stringValue = Self.feedbackText(message: account.message,
            previousAttemptFailure: account.registrationFeedback.previousAttemptFailure,
            registration: account.unified?.registrationMessage ?? "")
        renderSummary()
        phoneInvite.render(account)
        renderJoins()
        renderQueue()
        ownerSection.render(account)
        ownerSection.isHidden = folded
        // The approval queue is a management Mac's: an unregistered Mac has none to show.
        queue.isHidden = account.certificate == nil
        for (control, condition) in controls { control.isEnabled = !account.presentationBusy && condition() }
        if let review = account.unified?.review { confirmationButton?.state = account.unified?.confirmation.isConfirmed(for: review) == true ? .on : .off }
        // Leases, queue polling and status text do not replace live form controls or their field editor.
        let reviewKey = account.unified?.review.map { "\($0.planId):\($0.digest):\($0.challenge):\($0.management?.digest ?? "normal")" } ?? ""
        let expiredKey = account.unified?.expiredReview.map { "\($0.planId):\($0.requestExpiresAt):\($0.choice)" } ?? ""
        let key = [reviewKey, expiredKey, account.review?.pendingID ?? "", account.removing?.enrollmentID ?? "",
            account.certificate?.member.enrollmentID ?? "", String(account.certificate?.member.admin == true), account.registrationKeyPolicy.rawValue,
            account.selectedCapabilities.map(\.rawValue).joined(separator: ","), account.unified?.registrationCode ?? "",
            account.directory?.members.map { "\($0.enrollmentID):\($0.keyEpoch)" }.joined(separator: ",") ?? "",
            CommunityCapability.allCases.map { account.featureStatus($0) }.joined(separator: "|"), String(folded),
            String(account.mayReviewLocalConsent), String(account.mayOfferScreenLocalConsent),
            String(account.canPerformBiometricApproval), String(account.phoneInviteServiceReady)].joined(separator: "\n")
        guard body.beginUpdate(key: key) else { return }
        controls = []; confirmationButton = nil
        let column = body
        if let removing = account.removing {
            column.addArrangedSubview(NSTextField(labelWithString: "‘\(removing.name)’ 등록 해제"))
            column.addArrangedSubview(NSTextField(wrappingLabelWithString: "기기 키 \(removing.registrationFingerprint)\n이 기기는 모든 커뮤니티 Mac에 접근할 수 없게 됩니다. 연결 중인 화면도 목록 갱신 또는 최대 90초 이내에 닫힙니다."))
            let revoke = HumanButton(title: "인증하고 이 기기 등록 해제") { [weak account] proof in Task { await account?.revoke(proof) } }
            enabled(revoke); column.addArrangedSubview(revoke)
            column.addArrangedSubview(PresentationButton(title: "취소") { [weak account] in account?.reviewRemoval(nil) })
        } else if let review = account.unified?.review {
            let comparison = account.unified?.comparison ?? .membersUnknown
            let title = NSTextField(labelWithString: "\(review.plan.name) · 커뮤니티 입장 요청"); title.font = .boldSystemFont(ofSize: 16)
            column.addArrangedSubview(title)
            if review.plan.kind == .mobile {
                column.addArrangedSubview(NSTextField(wrappingLabelWithString: "이 휴대폰에서 앞으로 새 기기를 승인하려면 ‘이 모바일을 등록 승인 기기로 지정’을 선택하세요."))
                column.addArrangedSubview(NSTextField(wrappingLabelWithString: "관리 역할은 기본 변경하지 않습니다. 바꾸면 등록 코드를 비교한 뒤 같은 생체 인증 한 번으로 승인합니다. " + CommunityApprovalGuide.approverWatcherHint))
                for choice in CommunityManagementChoice.allCases {
                    let button = PresentationButton(title: (account.unified?.managementChoice == choice ? "✓ " : "") + choice.title) { [weak account] in Task { await account?.loadUnifiedReview(review.planId, choice: choice) } }
                    enabled(button); column.addArrangedSubview(button)
                }
            }
            // Revision 5 (2026-11-07): one line and the feature names; the long trust/delegation paragraphs only when comparing.
            column.addArrangedSubview(NSTextField(wrappingLabelWithString: review.plan.capabilities.map(\.title).joined(separator: " · ")))
            let approveTitle = review.management == nil ? "Touch ID로 승인" : "Touch ID로 기능·관리 역할 승인"
            if let reason = comparison.reason {
                column.addArrangedSubview(NSTextField(wrappingLabelWithString: reason))
                if review.plan.capabilities.contains(.desktopTrust) { column.addArrangedSubview(NSTextField(wrappingLabelWithString:"기기 신뢰: 두 Mac이 함께 승인되면 등록 키와 선택한 권한으로 연결·조작합니다. 기존 보류·차단·OS 권한은 유지합니다.")) }
                let digest = NSTextField(wrappingLabelWithString: "등록 코드 \(CommunityEnrollmentCode.formatted(digest: review.digest) ?? "확인 불가") · 기기 키 \(review.plan.hostKey.prefix(16))…")
                digest.font = .monospacedSystemFont(ofSize: 12, weight: .regular); column.addArrangedSubview(digest)
                let confirmed = account.unified?.confirmation.isConfirmed(for: review) == true
                let toggle = PresentationButton(title: "상대 기기의 등록 코드와 같음을 확인했습니다") { [weak account] in account?.confirmUnifiedRegistration(digest: review.digest, confirmed: account?.unified?.confirmation.isConfirmed(for: review) != true) }
                toggle.setButtonType(.switch); toggle.state = confirmed ? .on : .off; enabled(toggle); confirmationButton = toggle
                column.addArrangedSubview(toggle)
            } else {
                column.addArrangedSubview(NSTextField(wrappingLabelWithString: "이 이름의 요청은 하나뿐입니다. 승인하면 이 기기가 커뮤니티에 들어옵니다."))
            }
            let approve = HumanButton(title: approveTitle) { [weak account] proof in Task { await account?.approveUnified(proof, confirmedDigest: review.digest) } }
            enabled(approve, when: { [weak account] in account?.canPerformBiometricApproval == true && account?.unified?.approvalReady(for: review) == true }); column.addArrangedSubview(approve)
            column.addArrangedSubview(PresentationButton(title: "목록으로") { [weak account] in account?.dismissUnifiedReview() })
        } else if let review = account.review {
            let title = NSTextField(labelWithString: review.device.name); title.font = .boldSystemFont(ofSize: 16); column.addArrangedSubview(title)
            let scope = review.device.platform == "ios" ? "iPhone·iPad · 등록된 Mac에 연결하고 새 기기 등록을 승인" : "Mac · 화면 보기·조작 허용 요청"
            column.addArrangedSubview(NSTextField(wrappingLabelWithString: "\(scope)\n기기 키 \(review.fingerprint)\n본인이 참여시킨 기기인지 확인하세요."))
            let label = review.device.platform == "ios" ? "등록하고 모바일 승인 기기로 사용" : "이 기기 등록 승인"
            let approve = HumanButton(title: label) { [weak account] proof in Task { await account?.approve(proof) } }
            enabled(approve); column.addArrangedSubview(approve)
            column.addArrangedSubview(PresentationButton(title: "목록으로") { [weak account] in account?.dismissReview() })
        } else if let expired = account.unified?.expiredReview {
            let (notice, retry) = Self.expiredReviewControls(expired) { [weak account] original in
                Task { await account?.reloadExpiredUnifiedReview(original) }
            }
            column.addArrangedSubview(notice)
            enabled(retry, when: { [weak account] in
                account?.certificate?.member.admin == true && expired.requestExpiresAt > Int64(Date().timeIntervalSince1970 * 1000)
            })
            column.addArrangedSubview(retry)
            column.addArrangedSubview(PresentationButton(title: "목록으로") { [weak account] in account?.dismissUnifiedReview() })
        } else if folded {
            let more = PresentationButton(title: "자세히 · 이름·기능 선택·인증·위임 보기") { [weak self] in self?.detailsExpanded = true; self?.render() }
            more.identifier = NSUserInterfaceItemIdentifier("community-details-toggle"); column.addArrangedSubview(more)
        } else {
            if plainForm {
                let less = PresentationButton(title: "자세히 접기") { [weak self] in self?.detailsExpanded = false; self?.render() }
                less.identifier = NSUserInterfaceItemIdentifier("community-details-toggle"); column.addArrangedSubview(less)
            }
            if account.certificate == nil { column.addArrangedSubview(nameField) }
            column.addArrangedSubview(NSTextField(wrappingLabelWithString: "이 Mac의 최초 등록 인증 선택: " + account.registrationKeyPolicy.title))
            if account.canChooseKeyPolicy {
                for policy in CommunityOwnerVerificationPolicy.allCases {
                    let title = (account.registrationKeyPolicy == policy ? "✓ " : "○ ") + policy.title
                    let choice = PresentationButton(title: title) { [weak account] in account?.selectRegistrationKeyPolicy(policy) }
                    choice.identifier = NSUserInterfaceItemIdentifier("registration-key-policy-" + policy.rawValue)
                    enabled(choice, when: { [weak account] in account?.canChooseKeyPolicy == true }); column.addArrangedSubview(choice)
                }
                column.addArrangedSubview(NSTextField(wrappingLabelWithString: "새 기기 키에서만 선택합니다. 암호 허용 방식은 본인이 이 Mac의 정식 macOS 인증 창에 입력하며, 생체 등록 변경에도 키가 유지될 수 있습니다. 기존 키·정책은 바꾸지 않습니다."))
            }
            if account.registrationKeyPolicy == .macOSOwnerPresence {
                column.addArrangedSubview(NSTextField(wrappingLabelWithString: "일반 화면·Teams 등 선택 기능은 기존 관리 기기의 승인을 받아 사용합니다. 첫 관리자 만들기와 다른 Mac의 요청별 생체 승인 역할은 지원하지 않습니다. 이 Mac을 다른 생체 승인 기기가 제어하도록 하는 위임은 선택할 수 있습니다."))
            }
            if let code = account.unified?.registrationCode {
                let registration = NSTextField(wrappingLabelWithString: "이 기기의 등록 코드 \(code)\n관리 기기에 표시된 코드가 같은지 비교한 뒤 승인하세요. 이름만으로 승인하지 마세요.")
                if let expires = account.unified?.registrationExpiresAt { registration.stringValue += "\n코드 만료: " + Date(timeIntervalSince1970: Double(expires) / 1000).formatted(date: .omitted, time: .standard) }
                registration.font = .monospacedSystemFont(ofSize: 14, weight: .medium); column.addArrangedSubview(registration)
            }
            let nameField = nameField
            let selectedTitle = NSTextField(labelWithString: "이 기기에서 사용할 기능")
            selectedTitle.font = .boldSystemFont(ofSize: 14); column.addArrangedSubview(selectedTitle)
            let all = PresentationButton(title: "전체 선택") { [weak account] in account?.selectAllFeatures() }
            enabled(all); column.addArrangedSubview(all)
            for capability in CommunityCapability.allCases {
                let selected = account.selectedCapabilities.contains(capability)
                let toggle = PresentationButton(title: "\(selected ? "☑" : "☐") \(capability.title)") { [weak account] in
                    account?.selectFeature(capability, selected: !selected)
                }
                toggle.setAccessibilityValue(selected ? "선택됨" : "선택 안 됨")
                enabled(toggle,when:{ [weak account] in
                    guard let account else {return false}
                    if capability == .ownerDelegation {return [CommunityCapability.desktopTrust,.receiveView,.receiveControl].allSatisfy(account.selectedCapabilities.contains)}
                    return capability != .desktopTrust || account.selectedCapabilities.contains(.screenView) || account.selectedCapabilities.contains(.receiveView)
                })
                let status = NSTextField(wrappingLabelWithString: account.featureStatus(capability))
                status.font = .systemFont(ofSize: 11); status.textColor = .secondaryLabelColor
                let row = NSStackView(views: [toggle, status]); row.orientation = .horizontal; row.alignment = .centerY; row.spacing = 12
                toggle.widthAnchor.constraint(equalToConstant: 230).isActive = true
                column.addArrangedSubview(row)
                row.widthAnchor.constraint(equalTo: column.widthAnchor).isActive = true
            }
            column.addArrangedSubview(PresentationButton(title:"선택 변경 취소 · 기존 등록 유지") { [weak self,weak account] in account?.unified?.cancelSelectionChanges();self?.render() })
            column.addArrangedSubview(NSTextField(wrappingLabelWithString:"취소는 선택 편집만 되돌립니다. 이미 보낸 승인 요청은 원래 요청 번호로 결과를 계속 확인하며 자동 재전송하지 않습니다."))
            let request = HumanButton(title: "선택한 기능 한 번에 등록 요청") { [weak account] proof in
                account?.requestedName = nameField.stringValue; Task { await account?.requestUnifiedMembership(proof) }
            }
            enabled(request, when: { [weak account] in account?.supported == true && account?.selectedCapabilities.isEmpty == false }); column.addArrangedSubview(request)
            if account.certificate == nil {
                column.addArrangedSubview(NSTextField(wrappingLabelWithString: "커뮤니티를 만들면 이 Mac이 첫 등록 승인 기기가 됩니다. 이후 휴대폰의 등록 요청에서 승인 역할을 부여할 수 있습니다."))
                let create = HumanButton(title: "첫 관리 Mac으로 커뮤니티 만들기") { [weak account] proof in account?.requestedName = nameField.stringValue; Task { await account?.createCommunity(proof) } }
                enabled(create, when: { [weak account] in account?.supported == true && account?.canPerformBiometricApproval == true })
                let advanced = ViewerCommunityAdvancedSetup(create: create)
                column.addArrangedSubview(advanced)
                advanced.widthAnchor.constraint(equalTo: column.widthAnchor).isActive = true
            }
            if account.certificate?.member.admin == true, let directory = account.directory {
                for member in directory.members where member.enrollmentID != directory.selfEnrollmentID {
                    let remove = PresentationButton(title: "\(member.name) · 등록 해제…") { [weak account] in account?.reviewRemoval(member) }
                    enabled(remove); column.addArrangedSubview(remove)
                }
            }
            if account.certificate != nil {
                let leave = PresentationButton(title: "이 Mac 커뮤니티 등록 해제…") { [weak self, weak account] in
                    let alert = NSAlert(); alert.messageText = "이 Mac의 커뮤니티 원격 접근 등록을 해제할까요?"
                    alert.informativeText = "다시 참여하려면 기존 관리 기기의 새 승인이 필요합니다. 마지막 관리 기기는 먼저 다른 승인 기기를 등록해야 합니다."
                    alert.addButton(withTitle: "등록 해제"); alert.addButton(withTitle: "취소")
                    guard let self else { return }; alert.beginSheetModal(for: self.window) { response in
                        if response == .alertFirstButtonReturn { Task { await account?.leave() } }
                    }
                }
                enabled(leave); column.addArrangedSubview(leave)
            }
            column.addArrangedSubview(NSTextField(wrappingLabelWithString: "기존 관리 기기에서 선택 목록을 한 번 승인합니다. 등록된 데스크톱은 정상 사용 때 다시 인증하지 않습니다. 화면 기록·손쉬운 사용 등 OS 권한은 이 Mac에서 준비해야 하며, 등록만으로 모든 기능이 실행되지는 않습니다."))
        }
        if plainForm, account.mayReviewLocalConsent {
            let section = ViewerLocalSetup.section(account: account, start: { [weak self, weak account] proof, items, includePhone in
                guard let self, self.localSetup == nil else { return }
                if includePhone, self.phoneInvite.hasActiveRequest {
                    account?.presentRegistrationStatus("이미 준비 중이거나 표시된 휴대폰 QR이 있습니다. 그 QR의 결과를 먼저 확인해 주세요.")
                    return
                }
                self.localSetup = Task { [weak self] in
                    await account?.applyLocalSetup(proof, items: items, includePhone: includePhone) { [weak self] invite in
                        guard let self else { throw ScreenCommunityError.expired }
                        try self.phoneInvite.present(invite)
                    }
                    self?.localSetup = nil
                }
            }, enable: { enabled($0) })
            column.addArrangedSubview(section)
            section.widthAnchor.constraint(equalTo: column.widthAnchor).isActive = true
        }
        for field in column.arrangedSubviews.compactMap({ $0 as? NSTextField }) {
            field.widthAnchor.constraint(equalTo: column.widthAnchor).isActive = true
        }
    }
    static func expiredReviewControls(_ expired: ViewerEnrollmentReviewPresentation.Expired,
                                     onReview: @escaping (ViewerEnrollmentReviewPresentation.Expired) -> Void) -> (NSTextField, PresentationButton) {
        let notice = NSTextField(wrappingLabelWithString: "\(expired.message)\n‘\(expired.name)’의 120초 검토 시간이 끝나 코드 확인 체크를 해제했습니다. 같은 등록 요청을 다시 검토하고 등록 코드를 직접 확인해 주세요. 새 등록 요청이나 승인을 자동으로 보내지 않습니다.")
        let retry = PresentationButton(title: "같은 등록 요청 다시 검토") { onReview(expired) }
        return (notice, retry)
    }
    static func feedbackText(message: String, previousAttemptFailure: String?, registration: String) -> String {
        [message, previousAttemptFailure.map { "이전 등록 시도 결과: \($0)" } ?? "",
         registration.isEmpty ? "" : "등록 요청 기록: \(registration)"].filter { !$0.isEmpty }.joined(separator: "\n")
    }
    static func authenticationHelpControls(open: @escaping @MainActor (URL) -> Void = { _ in ViewerRegistrationHelp.openSettings() }) -> (NSTextField, PresentationButton) {
        let text = NSTextField(wrappingLabelWithString: ViewerRegistrationHelp.detail)
        text.font = .systemFont(ofSize: 11); text.textColor = .secondaryLabelColor
        let button = PresentationButton(title: ViewerRegistrationHelp.title) { open(ViewerRegistrationHelp.settingsURL) }
        button.identifier = NSUserInterfaceItemIdentifier("community-authentication-settings")
        return (text, button)
    }
    /// Folded only on the plain form of a registered Mac; a review, removal or expired review always shows in full.
    private var folded: Bool { plainForm && !detailsExpanded }
    /// The form a Mac fills for itself; a review, removal or expired review is never folded.
    private var plainForm: Bool {
        account.removing == nil && account.unified?.review == nil && account.review == nil && account.unified?.expiredReview == nil
    }
    private func renderSummary() {
        let summary = account.summary
        summaryLine.stringValue = summary.line; summaryNext.stringValue = summary.next
        let key = "\(summary.action)|\(account.presentationBusy)"
        guard key != summaryKey else { return }; summaryKey = key
        for view in summaryAction.arrangedSubviews { summaryAction.removeArrangedSubview(view); view.removeFromSuperview() }
        guard let title = summary.actionTitle else { return }
        let name = nameField
        let button = HumanButton(title: title) { [weak account] proof in
            switch summary.action {
            case .reviewOwnRequest(let plan): Task { await account?.loadUnifiedReview(plan) }
            case .requestAgain: Task { await account?.requestUnifiedMembership(proof) }
            case .requestAll:
                // The same request as 「선택한 기능 한 번에 등록 요청」 with every feature selected; still approved on the management device.
                account?.requestedName = name.stringValue; account?.selectAllFeatures(); Task { await account?.requestUnifiedMembership(proof) }
            case .none: break
            }
        }
        button.identifier = NSUserInterfaceItemIdentifier("community-summary-action")
        button.isEnabled = !account.presentationBusy && (summary.action != .requestAll || account.supported); summaryAction.addArrangedSubview(button)
    }
    /// Revision 6: every member sees who joined by itself, and may undo one that came after it (a management Mac: any).
    private func renderJoins() {
        let copy = ViewerJoinNoticeCopy(account.joinNotices)
        let key = copy.lines.map { "\($0.notice.joinId):\($0.notice.revocable)" }.joined(separator: ",") + "|\(copy.paused ?? "")|\(account.presentationBusy)"
        guard key != joinsKey else { return }; joinsKey = key
        for view in joins.arrangedSubviews { joins.removeArrangedSubview(view); view.removeFromSuperview() }
        joins.isHidden = copy.isEmpty
        guard !copy.isEmpty else { return }
        let title = NSTextField(labelWithString: ViewerJoinNoticeCopy.title); title.font = .boldSystemFont(ofSize: 14); joins.addArrangedSubview(title)
        for line in copy.lines {
            joins.addArrangedSubview(NSTextField(wrappingLabelWithString: line.text))
            guard line.notice.revocable else { continue }
            let notice = line.notice
            let undo = HumanButton(title: "인증하고 ‘\(notice.name)’ 해제") { [weak account] proof in Task { await account?.revokeJoin(notice, proof) } }
            undo.isEnabled = !account.presentationBusy; joins.addArrangedSubview(undo)
        }
        if let paused = copy.paused { joins.addArrangedSubview(NSTextField(wrappingLabelWithString: paused)) }
        for field in joins.arrangedSubviews.compactMap({ $0 as? NSTextField }) { field.widthAnchor.constraint(equalTo: joins.widthAnchor).isActive = true }
    }
    private func renderQueue() {
        let status = account.unified?.pendingStatus ?? (account.supported ? "등록 상태 조회 필요" : "커뮤니티 서비스 설정 필요")
        let key = [status, account.unified?.pending.map { $0.planId + $0.name }.joined() ?? "", account.pending.map { $0.id + $0.name }.joined(), String(account.presentationBusy)].joined(separator: "|")
        guard key != queueKey else { return }; queueKey = key
        for view in queue.arrangedSubviews { queue.removeArrangedSubview(view); view.removeFromSuperview() }
        let title = NSTextField(labelWithString: "관리 역할·승인 요청"); title.font = .boldSystemFont(ofSize: 14); queue.addArrangedSubview(title)
        let label = NSTextField(wrappingLabelWithString: status); queue.addArrangedSubview(label)
        if account.certificate?.member.admin == true {
            for item in account.unified?.pending ?? [] {
                let button = PresentationButton(title: "\(item.name) · 기능 등록 검토") { [weak account] in Task { await account?.loadUnifiedReview(item.planId) } }
                button.isEnabled = !account.presentationBusy; queue.addArrangedSubview(button)
            }
            for item in account.pending {
                let button = PresentationButton(title: "\(item.name) · 기존 등록 검토") { [weak account] in Task { await account?.loadReview(item.id) } }
                button.isEnabled = !account.presentationBusy; queue.addArrangedSubview(button)
            }
        }
        for field in queue.arrangedSubviews.compactMap({ $0 as? NSTextField }) { field.widthAnchor.constraint(equalTo: queue.widthAnchor).isActive = true }
    }
}
/// An unchanged semantic form keeps its controls, entered text, confirmation and focus during status polling.
@MainActor
class ViewerCommunityStableBody: NSStackView {
    private var currentKey: String?
    func beginUpdate(key: String) -> Bool {
        guard currentKey != key else { return false }; currentKey = key
        for view in arrangedSubviews { removeArrangedSubview(view); view.removeFromSuperview() }
        return true
    }
}

/// The normal join/request remains the primary action. A first community is an explicit, folded alternative;
/// expanding it never replaces the live form, asks for authentication, or invokes the protected create action.
@MainActor
final class ViewerCommunityAdvancedSetup: NSStackView {
    private let create: HumanButton
    private let notice = NSTextField(wrappingLabelWithString: "이미 사용하는 커뮤니티가 없을 때만 새로 만듭니다. 기존 커뮤니티에 참여하려면 위의 등록 요청을 사용하세요.")
    private var noticeWidth: NSLayoutConstraint?
    init(create: HumanButton) {
        self.create = create
        super.init(frame: .zero)
        orientation = .vertical; alignment = .leading; spacing = 8
        let toggle = PresentationButton(title: "고급 · 첫 커뮤니티 만들기") { [weak self] in self?.toggle() }
        addArrangedSubview(toggle)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    private func toggle() {
        if create.superview == nil {
            addArrangedSubview(notice); addArrangedSubview(create)
            let constraint = notice.widthAnchor.constraint(equalTo: widthAnchor)
            constraint.isActive = true; noticeWidth = constraint
        } else {
            noticeWidth?.isActive = false; noticeWidth = nil
            for view in [notice, create] { removeArrangedSubview(view); view.removeFromSuperview() }
        }
    }
}
#endif
