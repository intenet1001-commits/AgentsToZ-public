#if os(macOS)
import AppKit
import ScreenControlCore

@MainActor
enum ViewerLocalSetup {
    static func title(_ item: CommunityLocalConsent.Item) -> String {
        switch item {
        case .trustedReceive: "다른 기기에서 이 Mac 화면 보기·제어 허용"
        case .instructions: "AgentsToZ 공통 AI 지침을 전역 설정에 설치"
        case .englishTranslation: "공통 지침에 영어 번역 먼저 추가"
        case .agyMCP: "Antigravity 전역 MCP에 AgentsToZ 연결"
        case .claudeMCP: "Claude 전역 MCP에 AgentsToZ 연결"
        case .codexMCP: "Codex 전역 MCP에 AgentsToZ 연결"
        case .hermesMCP: "Hermes 전역 MCP에 AgentsToZ 연결"
        default: item.rawValue
        }
    }

    static func result(_ status: String?) -> String {
        switch status {
        case "applied", "installed", "enabled": "설정됨"
        case "already-enabled", "already-installed", "already-applied": "이미 설정됨"
        case "conflict": "기존 설정과 충돌"
        default: "앱에서 상태 확인 필요"
        }
    }

    static func section(account: ViewerCommunityAccount, start: @escaping (HumanProof, [CommunityLocalConsent.Item], Bool) -> Void,
                        enable: (NSControl) -> Void) -> NSStackView {
        let column = NSStackView()
        column.orientation = .vertical
        column.alignment = .leading
        column.spacing = 6
        let title = NSTextField(labelWithString: "이 Mac 설정 한 번에 승인")
        title.font = .boldSystemFont(ofSize: 14)
        column.addArrangedSubview(title)
        column.addArrangedSubview(NSTextField(wrappingLabelWithString:
            "고른 설정만 적용합니다. 공통 AI 지침을 고르면 아래 영어 번역 설정도 함께 적용됩니다. 화면 수신에는 macOS 권한과 안전 확인이 필요합니다."))
        let supported: [CommunityLocalConsent.Item] = [.instructions, .englishTranslation, .agyMCP, .claudeMCP, .codexMCP, .hermesMCP]
            + (account.mayOfferScreenLocalConsent ? [.trustedReceive] : [])
        var picked: Set<CommunityLocalConsent.Item> = []
        var includePhone = false
        for item in supported {
            let label = Self.title(item)
            weak var button: HumanButton?
            let toggle = HumanButton(title: "☐ \(label)") { _ in
                if picked.remove(item) == nil { picked.insert(item) }
                let selected = picked.contains(item)
                button?.title = "\(selected ? "☑" : "☐") \(label)"
                button?.setAccessibilityValue(selected ? "선택됨" : "선택 안 됨")
            }
            button = toggle
            toggle.setAccessibilityValue("선택 안 됨")
            enable(toggle)
            column.addArrangedSubview(toggle)
        }
        if account.phoneInviteServiceReady {
            let label = "휴대폰 한 대를 연결할 QR도 발급"
            weak var button: HumanButton?
            let toggle = HumanButton(title: "☐ \(label)") { _ in
                includePhone.toggle()
                button?.title = "\(includePhone ? "☑" : "☐") \(label)"
                button?.setAccessibilityValue(includePhone ? "선택됨" : "선택 안 됨")
            }
            button = toggle
            toggle.setAccessibilityValue("선택 안 됨")
            enable(toggle); column.addArrangedSubview(toggle)
        }
        let confirm = HumanButton(title: "고른 설정을 인증하고 적용") { [weak account] proof in
            guard !picked.isEmpty else { account?.presentRegistrationStatus("승인할 설정을 골라 주세요."); return }
            guard !picked.contains(.englishTranslation) || picked.contains(.instructions) else {
                account?.presentRegistrationStatus("영어 번역을 추가하려면 공통 AI 지침도 선택해 주세요.")
                return
            }
            let items = CommunityLocalConsent.Item.allCases.filter(picked.contains)
            start(proof, items, includePhone)
        }
        enable(confirm)
        column.addArrangedSubview(confirm)
        return column
    }
}
#endif
