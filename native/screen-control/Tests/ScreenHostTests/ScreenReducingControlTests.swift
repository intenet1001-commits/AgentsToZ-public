#if os(macOS)
import Foundation
@testable import ScreenHost
import XCTest

// The stable accessibility identifiers an agent presses the lowering controls by (Screen automation phase 0). Only
// lowering controls have one; tests/screen-workroom-reducing-ax-ids.test.ts checks the app sources use exactly these
// and that no raising control carries any. Nothing here opens a window or presses anything.
final class ScreenReducingControlTests: XCTestCase {
    func testFixedIdentifiersAreDistinctAndNamespaced() {
        let fixed = [ScreenReducingControl.menuOff, ScreenReducingControl.menuDisconnect, ScreenReducingControl.statusOff,
                     ScreenReducingControl.statusDisconnect, ScreenReducingControl.menuMacDisconnect,
                     ScreenReducingControl.statusMacDisconnect]
            + ScreenSessionBarAction.allCases.compactMap(\.reducingAccessibilityIdentifier)
        XCTAssertEqual(fixed, ["agentstoz.screen.reduce.menu.off", "agentstoz.screen.reduce.menu.disconnect",
                               "agentstoz.screen.reduce.status.off", "agentstoz.screen.reduce.status.disconnect",
                               "agentstoz.screen.reduce.menu.mac-disconnect", "agentstoz.screen.reduce.status.mac-disconnect",
                               "agentstoz.screen.reduce.session-bar.hold", "agentstoz.screen.reduce.session-bar.view-only",
                               "agentstoz.screen.reduce.session-bar.end"])
        XCTAssertEqual(Set(fixed).count, fixed.count)
        for identifier in fixed { XCTAssertTrue(identifier.hasPrefix(ScreenReducingControl.prefix), identifier) }
        XCTAssertTrue(ScreenReducingControl.workroomOffPrefix.hasPrefix(ScreenReducingControl.prefix))
    }

    func testOnlyLoweringSessionBarPillsHaveAnIdentifier() {
        XCTAssertNil(ScreenSessionBarAction.handBack.reducingAccessibilityIdentifier, "다시 넘기기 raises: no stable handle")
        XCTAssertNil(ScreenSessionBarAction.files.reducingAccessibilityIdentifier, "받은 파일 changes no access")
        for action in ScreenSessionBarAction.allCases where action.reducingAccessibilityIdentifier != nil {
            XCTAssertFalse(action.needsPersonAtMac, "\(action) has an identifier but needs a person at this Mac")
        }
        XCTAssertEqual(ScreenSessionBarAction.takeOver.label, "원격 입력 멈추기")
    }

    func testTheMacSessionDisconnectOnlyLowers() {
        // Its identifier rides on `button(_:)`, which draws a raising choice as a HardwareButton: it must stay a plain one.
        XCTAssertFalse(ControllerSectionAction.disconnect.raises, "끊기 for another Mac's session takes privilege away")
    }

    func testWorkroomRowKeyIsTheFirstEightFingerprintCharacters() {
        let fingerprint = "AB12CD34" + String(repeating: "e", count: 56)
        let identifier = ScreenReducingControl.workroomOff(deviceID: fingerprint)
        XCTAssertEqual(identifier, "agentstoz.screen.reduce.workroom-off.ab12cd34")
        XCTAssertFalse(identifier.lowercased().contains(fingerprint.lowercased()), "never the whole fingerprint")
        XCTAssertEqual(ScreenReducingControl.workroomOff(deviceID: fingerprint.lowercased()), identifier,
                       "the verdict's lowercase fp prefix finds the same row")
    }

    func testANonHexOrShortDeviceIDNeverReachesTheIdentifier() {
        for id in ["", "ab12", "민수의 iPhone 15", "192.168.0.12", "ab12cd3g" + String(repeating: "0", count: 56)] {
            XCTAssertEqual(ScreenReducingControl.workroomOff(deviceID: id), "agentstoz.screen.reduce.workroom-off.unknown", id)
        }
    }
}
#endif
