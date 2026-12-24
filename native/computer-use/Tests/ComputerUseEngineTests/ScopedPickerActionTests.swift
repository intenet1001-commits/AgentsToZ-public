import XCTest
import ApplicationServices
@testable import ComputerUseEngine

final class ScopedPickerActionTests: XCTestCase {
    @MainActor func testComboBoxOpensItsAdvertisedMenuInsteadOfOnlyTakingTextFocus() {
        XCTAssertEqual(ScopedAccessibilityInput.pickerAction(role: "AXComboBox", available: [kAXShowMenuAction]), kAXShowMenuAction)
        XCTAssertEqual(ScopedAccessibilityInput.pickerAction(role: "AXComboBox", available: [kAXPressAction]), kAXPressAction)
    }

    @MainActor func testPickerKeepsItsPrimaryPressAndUsesOnlyOneAdvertisedAction() {
        for role in ["AXComboBox", "AXPopUpButton"] {
            XCTAssertEqual(ScopedAccessibilityInput.pickerAction(role: role,
                available: [kAXPressAction, kAXShowMenuAction]), kAXPressAction)
            XCTAssertEqual(ScopedAccessibilityInput.pickerAction(role: role,
                available: [kAXShowMenuAction]), kAXShowMenuAction)
            XCTAssertNil(ScopedAccessibilityInput.pickerAction(role: role, available: []))
            XCTAssertNil(ScopedAccessibilityInput.pickerAction(role: role, available: [kAXConfirmAction]))
        }
    }

    @MainActor func testOrdinaryButtonsAndTextFieldsKeepTheirExistingClickBehavior() {
        for role in ["AXButton", "AXTextField", "AXTextArea", "AXSecureTextField", "AXWindow", "AXMenuItem"] {
            XCTAssertNil(ScopedAccessibilityInput.pickerAction(role: role,
                available: [kAXPressAction, kAXShowMenuAction]))
        }
    }
}
