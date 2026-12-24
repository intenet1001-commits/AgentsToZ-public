import Foundation

/// Stable accessibility identifiers for the Screen controls that only take privilege away: 끄기, 연결 끊기 and a phone's
/// 「워크룸에도 쓰기」 끄기 (2026-12-08, Screen automation phase 0). An agent's osascript/AX finds and presses these by
/// identity instead of by button index; the row buttons read 'missing value' for their name in build 4006, so an index
/// was the only handle and could land on the row's neighbour.
///
/// Only lowering controls carry one. A control that raises privilege (켜기, 다시 켜기, 다시 넘기기, QR, 승인, 켜 두기,
/// 네트워크 승인, 중계, 커뮤니티 확인, 등록·해지) stays without an identifier, so a script has no stable handle on it;
/// its gate (`HardwareButton`, `ScreenInputOrigin`, OS authentication) is unchanged either way. The session bar's pills
/// say theirs through `ScreenSessionBarAction.reducingAccessibilityIdentifier` (that file compiles alone for the
/// offscreen render check). tests/screen-workroom-reducing-ax-ids.test.ts pins both lists against the sources.
public enum ScreenReducingControl {
    public static let prefix = "agentstoz.screen.reduce."
    /// The menu bar's 「끄기」 (on or waiting: one of the two shows at a time).
    public static let menuOff = prefix + "menu.off"
    /// The menu bar's 「연결 끊기 (⌃⌥⌘.)」 for a phone session.
    public static let menuDisconnect = prefix + "menu.disconnect"
    /// The 「Mac 연결」 window's 「끄기」 (on or waiting: one of the two shows at a time).
    public static let statusOff = prefix + "status.off"
    /// The 「Mac 연결」 window's 「연결 끊기」 for a phone session.
    public static let statusDisconnect = prefix + "status.disconnect"
    /// The menu bar's 「이전 직접 등록 관리 › 끊기 (⌃⌥⌘.)」 for another Mac's session (`ControllerSectionAction.disconnect`,
    /// which never raises).
    public static let menuMacDisconnect = prefix + "menu.mac-disconnect"
    /// The 「Mac 연결」 window's 「이전 직접 등록 관리 › 끊기」 for another Mac's session.
    public static let statusMacDisconnect = prefix + "status.mac-disconnect"
    /// One phone row's 「워크룸에도 쓰기」 「끄기」, followed by `rowKeyLength` hex characters of its fingerprint.
    public static let workroomOffPrefix = prefix + "workroom-off."
    /// Eight characters: enough to tell this Mac's few phones apart, and what `--workroom-verdict`'s `fp` starts with.
    /// Never the whole fingerprint, a name, an address or a token.
    public static let rowKeyLength = 8

    /// The identifier of `deviceID`'s 「끄기」: the first eight characters of its fingerprint, lowercased. A device ID that
    /// is not hex (no registration makes one) gets the fixed `unknown` key, never its text.
    public static func workroomOff(deviceID: String) -> String {
        let key = deviceID.prefix(rowKeyLength).lowercased()
        let hex = key.count == rowKeyLength && key.allSatisfy { $0.isASCII && $0.isHexDigit }
        return workroomOffPrefix + (hex ? key : "unknown")
    }
}
