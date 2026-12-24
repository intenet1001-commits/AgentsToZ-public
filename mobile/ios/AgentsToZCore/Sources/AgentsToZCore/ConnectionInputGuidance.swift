import Foundation

/// The address box and QR scanner share validators, but their next steps differ.
/// Guidance never includes the rejected input (which may contain a pairing secret).
public enum ConnectionInputGuidance {
    public static func introduction(isMacCompatible: Bool) -> String {
        isMacCompatible
            ? "이 앱은 다른 컴퓨터의 AgentsToZ에 원격으로 연결합니다. 프로그램 설치와 프로젝트 실행은 연결한 컴퓨터에서 진행합니다."
            : "컴퓨터에서 하던 일을 이 기기에서 이어가세요."
    }

    /// Where text that should hold a 「폰 연결 링크」 came from.
    public enum ConnectLinkSource: Sendable { case pasted, opened }

    /// No `agentstoz://connect#…` in the text.
    public static func connectLinkMissing(from source: ConnectLinkSource) -> String {
        switch source {
        case .pasted:
            "복사한 내용에서 AgentsToZ 폰 연결 링크를 찾지 못했습니다. Mac의 원격제어 창에서 「폰 연결 링크 복사」를 다시 눌러 주세요."
        case .opened:
            "이 링크에는 AgentsToZ 폰 연결 정보가 없습니다. Mac의 원격제어 창에서 「폰 연결 링크 복사」를 눌러 새 링크를 받은 뒤 그 링크를 눌러 주세요."
        }
    }

    /// A connect link whose payload is damaged or from a format this app does not read.
    public static let connectLinkUnusable =
        "폰 연결 링크가 손상되었거나 이 앱이 지원하지 않는 형식입니다. Mac에서 링크를 다시 복사하거나 앱을 업데이트하세요."

    public static func failure(addressField: Bool, httpsInput: Bool, fallback: String?) -> String {
        if addressField {
            return "연결 주소를 확인해 주세요. 개인 포털은 https://로 시작하는 주소를 입력하세요. 컴퓨터에서 복사한 연결 링크나 QR 주소는 전체를 붙여 넣어 주세요."
        }
        return httpsInput
            ? "개인 포털의 HTTPS 주소 또는 컴퓨터의 인터넷 연결 QR을 확인해 주세요."
            : fallback ?? "QR을 확인해 주세요."
    }
}
