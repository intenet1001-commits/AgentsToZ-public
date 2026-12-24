/// 「에포트 자동 · high」: another Mac's effort setting as its own screen names it, read from the `agent-settings` status.
/// Display only. The setting changes on that Mac's screen, never from this phone.
public enum MacEffortLabel {
    /// `mode` is the Mac's auto/recommend/off; a legacy Mac without `mode` reports only its `auto` switch.
    public static func text(mode: String?, auto: Bool, level: String?) -> String {
        let name: String
        switch mode ?? (auto ? "auto" : "off") {
        case "auto": name = "에포트 자동"
        case "recommend": name = "에포트 추천만"
        case "off": name = "에포트 자동 꺼짐"
        default: name = "에포트 기존 설정"
        }
        guard let level, !level.isEmpty else { return name }
        return "\(name) · \(level)"
    }
    /// Said under the label, so the phone never looks like a place to change it.
    public static let changesOnThatMac = "다른 기기의 에포트 자동 설정은 그 기기 화면에서만 바꿀 수 있습니다."
}
