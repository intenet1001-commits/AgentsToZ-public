#if os(macOS)
import Carbon
import CoreGraphics
import Foundation
import IOKit.pwr_mgt
import os
import ScreenControlCore

/// Operations are synchronous and ordered under the receiver's admission lock. An interrupted sequence is uncertain:
/// text may have reached the foreground app even when Return is withheld.
func performPreparedTextAndReturn(postText: () -> Bool, mayPostReturn: () -> Bool,
                                  postReturn: () -> Void) -> ScreenTextReturnResult {
    guard postText(), mayPostReturn() else { return .unknown }
    postReturn()
    return .posted
}

/// Keep each Unicode scalar intact when splitting the UTF-16 accepted by CGEvent.
/// In particular, a supplementary scalar must not be split into separate key events.
func screenTextUTF16Chunks(_ text: String) -> [[UInt16]] {
    let units = Array(text.utf16)
    var chunks: [[UInt16]] = []
    var start = 0
    while start < units.count {
        var end = min(start + 20, units.count)
        if end < units.count, (0xD800...0xDBFF).contains(units[end - 1]),
           (0xDC00...0xDFFF).contains(units[end]) {
            end -= 1
        }
        chunks.append(Array(units[start..<end]))
        start = end
    }
    return chunks
}

/// The fields a hardware mouse stream carries that `CGEvent(mouseEventSource:…)` leaves at 0 (2026-11-14). Each press
/// gets a new mouse event number that its drags and its release repeat, a drag repeats its press's click count, and
/// every move says how far the pointer went. Before this a Viewer title-bar drag reached 3호 (macOS 26.5) as a press and
/// drags the window never followed, while clicks worked: every injected event read number 0, delta 0. Chromium's Mac
/// host numbers a press, its drags and its release the same way and sets the click state on drags (macOS 27 ignores a
/// drag whose number is not its press's). Deltas are whole points rounded to nearest with the rest carried, so they add
/// up to the distance the pointer moved within half a point (truncating lost whole points to floating-point noise).
struct InjectedMouseFields: Sendable, Equatable {
    private(set) var lastNumber: Int64 = 0
    private var pressed: [MouseButton: Int64] = [:]
    private var remainderX: Double = 0
    private var remainderY: Double = 0

    /// A press of `button`: the new number its drags and release carry.
    mutating func press(_ button: MouseButton) -> Int64 {
        lastNumber = lastNumber >= Int64(Int32.max) ? 1 : lastNumber + 1
        pressed[button] = lastNumber
        return lastNumber
    }

    /// The release of `button` carries its press's number (a release with no press here gets the latest one).
    mutating func release(_ button: MouseButton) -> Int64 {
        pressed.removeValue(forKey: button) ?? lastNumber
    }

    /// A drag while `button` is held carries that press's number; a plain move carries none.
    func drag(_ button: MouseButton) -> Int64? { pressed[button] }

    /// Whole points from `from` to `to`, the rest carried to the next move.
    mutating func delta(from: CGPoint, to: CGPoint) -> (dx: Int64, dy: Int64) {
        let x = to.x - from.x + remainderX, y = to.y - from.y + remainderY
        let dx = x.rounded(), dy = y.rounded()
        remainderX = x - dx; remainderY = y - dy
        return (Int64(dx), Int64(dy))
    }

    /// The pointer jumped without moving (display change, reconciling with the real cursor): no fraction to carry.
    mutating func jumped() { remainderX = 0; remainderY = 0 }
}

/// Posts the phone's input to this Mac as HID events (DESIGN 「입력」). It only ever sees events `InputReceiver`
/// already decoded and admitted. Needs Accessibility permission for AgentsToZ Screen alone.
public final class InputInjector: Sendable {
    private struct State {
        /// The display the phone sees, in global coordinates.
        var bounds: CGRect
        var location: CGPoint
        var held = Set<MouseButton>()
        var lastDown: (button: MouseButton, at: TimeInterval, location: CGPoint, count: Int64)?
        var remoteCapsLock: Bool?
        var fields = InjectedMouseFields()
    }

    private let doubleClick: TimeInterval
    private let state: OSAllocatedUnfairLock<State>

    public static var canPostEvents: Bool { CGPreflightPostEventAccess() }
    public static var isAllowed: Bool { canPostEvents && LocalInputMonitor.isAllowed }

    /// Shows the system prompt the first time; afterwards the person enables it in System Settings.
    public static func request() { _ = CGRequestPostEventAccess() }

    public var remoteCapsLock: Bool {
        state.withLockUnchecked { $0.remoteCapsLock } ?? CGEventSource.flagsState(.hidSystemState).contains(.maskAlphaShift)
    }
    public func setRemoteCapsLock(_ enabled: Bool) { state.withLockUnchecked { $0.remoteCapsLock = enabled } }

    /// Legacy diagnostic for compatibility checks. Production arbitration uses LocalInputMonitor's tagged passive
    /// observations; a shared HID clock cannot distinguish simultaneous human and injected events of the same kind.
    public static func secondsSinceHIDEvent(_ kind: LocalInputKind) -> Double? {
        let types: [CGEventType] = switch kind {
        case .pointer: [.mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged]
        case .button: [.leftMouseDown, .rightMouseDown, .otherMouseDown]
        case .scroll: [.scrollWheel]
        // Modifier keys arrive as flagsChanged, not keyDown.
        case .key: [.keyDown, .flagsChanged]
        }
        return types.map { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) }
            .filter { $0.isFinite && $0 >= 0 }.min()
    }

    /// `displayID` is the display the phone sees; pointer positions are fractions of it.
    public init(displayID: CGDirectDisplayID) {
        let bounds = CGDisplayBounds(displayID)
        // The person's own double-click speed (System Settings → Mouse).
        doubleClick = UserDefaults.standard.object(forKey: "com.apple.mouse.doubleClickThreshold") as? Double ?? 0.5
        state = OSAllocatedUnfairLock(uncheckedState: State(bounds: bounds, location: CGPoint(x: bounds.midX, y: bounds.midY)))
    }

    /// The phone now sees `displayID` (HostCapture changed display): pointer fractions map onto it, and a click before
    /// the next move lands in its middle rather than on the display before.
    public func setDisplay(_ displayID: CGDirectDisplayID) {
        let bounds = CGDisplayBounds(displayID)
        state.withLockUnchecked { state in
            guard state.bounds != bounds else { return }
            state.bounds = bounds
            state.location = CGPoint(x: bounds.midX, y: bounds.midY)
            state.fields.jumped()
        }
    }

    /// Reconciles the client arrow only at session start, display selection and local-priority resume.
    public func currentPointerPosition() -> ScreenPointerPosition? {
        guard let point = CGEvent(source: nil)?.location, point.x.isFinite, point.y.isFinite else { return nil }
        return state.withLockUnchecked { state in
            guard state.bounds.width > 1, state.bounds.height > 1, state.held.isEmpty else { return nil }
            let x = min(1, max(0, (point.x - state.bounds.minX) / (state.bounds.width - 1)))
            let y = min(1, max(0, (point.y - state.bounds.minY) / (state.bounds.height - 1)))
            state.location = CGPoint(x: state.bounds.minX + x * (state.bounds.width - 1),
                                     y: state.bounds.minY + y * (state.bounds.height - 1))
            state.fields.jumped()
            return .init(x: UInt16((x * Double(UInt16.max)).rounded()), y: UInt16((y * Double(UInt16.max)).rounded()))
        }
    }

    public func inject(_ event: InputEvent) {
        let source = CGEventSource(stateID: .hidSystemState)
        switch event {
        case let .pointerMove(x, y):
            let move = state.withLockUnchecked { state -> (point: CGPoint, held: MouseButton?, number: Int64?, clicks: Int64, delta: (dx: Int64, dy: Int64)) in
                let bounds = state.bounds, from = state.location
                state.location = CGPoint(x: bounds.minX + x * (bounds.width - 1), y: bounds.minY + y * (bounds.height - 1))
                let delta = state.fields.delta(from: from, to: state.location)
                // The left button leads a drag, as the event type below says.
                let held = state.held.min()
                let clicks = held.flatMap { button in state.lastDown.map { $0.button == button ? $0.count : 1 } } ?? 1
                return (state.location, held, held.flatMap { state.fields.drag($0) }, clicks, delta)
            }
            let type: CGEventType = switch move.held {
            case .left: .leftMouseDragged
            case .right: .rightMouseDragged
            case .middle: .otherMouseDragged
            case nil: .mouseMoved
            }
            let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: move.point, mouseButton: cgButton(move.held ?? .left))
            event?.setIntegerValueField(.mouseEventDeltaX, value: move.delta.dx)
            event?.setIntegerValueField(.mouseEventDeltaY, value: move.delta.dy)
            if let number = move.number {
                event?.setIntegerValueField(.mouseEventNumber, value: number)
                event?.setIntegerValueField(.mouseEventClickState, value: move.clicks)
            }
            post(event)
        case let .button(button, isDown):
            let (location, count, number) = state.withLockUnchecked { state -> (CGPoint, Int64, Int64) in
                let now = ProcessInfo.processInfo.systemUptime
                var count: Int64 = 1
                let number: Int64
                if isDown {
                    if let last = state.lastDown, last.button == button, now - last.at <= doubleClick,
                       hypot(last.location.x - state.location.x, last.location.y - state.location.y) <= 4 {
                        count = last.count + 1
                    }
                    state.lastDown = (button, now, state.location, count)
                    state.held.insert(button)
                    number = state.fields.press(button)
                } else {
                    count = state.lastDown.map { $0.button == button ? $0.count : 1 } ?? 1
                    state.held.remove(button)
                    number = state.fields.release(button)
                }
                return (state.location, count, number)
            }
            let type: CGEventType = switch (button, isDown) {
            case (.left, true): .leftMouseDown
            case (.left, false): .leftMouseUp
            case (.right, true): .rightMouseDown
            case (.right, false): .rightMouseUp
            case (.middle, true): .otherMouseDown
            case (.middle, false): .otherMouseUp
            }
            let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: location, mouseButton: cgButton(button))
            event?.setIntegerValueField(.mouseEventClickState, value: count)
            event?.setIntegerValueField(.mouseEventNumber, value: number)
            post(event)
        case let .scroll(dx, dy):
            post(CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2,
                         wheel1: Int32(dy.rounded()), wheel2: Int32(dx.rounded()), wheel3: 0))
        case let .key(code, isDown, modifiers):
            let event = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(code), keyDown: isDown)
            event?.flags = flags(modifiers)
            post(event)
        case .textAndReturn:
            // Compound requests are handled only by injectTextAndReturn after one admission.
            return
        case let .text(text):
            // Typed as Unicode characters, never pasted: the clipboard stays out of it (SR-17).
            for chunk in screenTextUTF16Chunks(text) {
                for isDown in [true, false] {
                    let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: isDown)
                    event?.flags = []
                    chunk.withUnsafeBufferPointer { event?.keyboardSetUnicodeString(stringLength: $0.count, unicodeString: $0.baseAddress) }
                    post(event)
                }
            }
        }
    }

    /// Preallocate every event, then post text before Return. `posted` is not an application receipt.
    /// A physical input or Secure Event Input observed after text prevents Return and reports uncertainty.
    public func injectTextAndReturn(_ text: String, physicalInput: PhysicalInputProbe,
                                    lockScreen: Bool = false) -> ScreenTextReturnResult {
        if lockScreen { return injectLockScreenPassword(text, physicalInput: physicalInput) }
        let before = physicalInput()
        guard before.available, !before.secureInput, !before.held, Self.canPostEvents,
              before.lastEvent.map({ ContinuousClock.now >= $0 + .seconds(3) }) ?? true else { return .blocked }
        let source = CGEventSource(stateID: .hidSystemState)
        var textEvents: [CGEvent] = []
        for chunk in screenTextUTF16Chunks(text) {
            for isDown in [true, false] {
                guard let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: isDown) else { return .blocked }
                event.flags = []
                chunk.withUnsafeBufferPointer { event.keyboardSetUnicodeString(stringLength: $0.count, unicodeString: $0.baseAddress) }
                textEvents.append(event)
            }
        }
        guard let down = CGEvent(keyboardEventSource: source, virtualKey: 0x24, keyDown: true),
              let up = CGEvent(keyboardEventSource: source, virtualKey: 0x24, keyDown: false) else { return .blocked }
        down.flags = []; up.flags = []
        func noTakeover() -> Bool {
            let after = physicalInput()
            return after.available && !after.secureInput && !after.held && Self.canPostEvents
                && after.lastEvent == before.lastEvent
        }
        return performPreparedTextAndReturn(postText: {
            for index in stride(from: 0, to: textEvents.count, by: 2) {
                guard noTakeover() else { return false }
                // Never strand a synthetic key-down if a physical event arrives between the pair.
                post(textEvents[index]); post(textEvents[index + 1])
            }
            return true
        }, mayPostReturn: noTakeover, postReturn: { post(down); post(up) })
    }

    /// The Mac's own lock screen (D-3, S0-2): its password field holds Secure Event Input, so that alone does not
    /// refuse. The display is woken first and the field given a moment to appear; the password goes as the key codes of
    /// the ASCII-capable layout the lock screen uses (Unicode-string events are not taken there), then Return.
    /// Only called while `ScreenLock` says this session is locked, so this never types into another app's field.
    func injectLockScreenPassword(_ text: String, physicalInput: PhysicalInputProbe) -> ScreenTextReturnResult {
        let before = physicalInput()
        guard before.available, !before.held, !before.heldAtMac, Self.canPostEvents, !text.isEmpty else { return .blocked }
        let source = CGEventSource(stateID: .hidSystemState)
        let keys = LockScreenKeys.current()
        var textEvents: [CGEvent] = []
        for character in text {
            if let stroke = keys[character] {
                for isDown in [true, false] {
                    guard let event = CGEvent(keyboardEventSource: source, virtualKey: stroke.code, keyDown: isDown) else { return .blocked }
                    event.flags = stroke.shift ? .maskShift : []
                    textEvents.append(event)
                }
            } else {
                let units = Array(String(character).utf16)
                for isDown in [true, false] {
                    guard let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: isDown) else { return .blocked }
                    event.flags = []
                    units.withUnsafeBufferPointer { event.keyboardSetUnicodeString(stringLength: $0.count, unicodeString: $0.baseAddress) }
                    textEvents.append(event)
                }
            }
        }
        guard let down = CGEvent(keyboardEventSource: source, virtualKey: 0x24, keyDown: true),
              let up = CGEvent(keyboardEventSource: source, virtualKey: 0x24, keyDown: false) else { return .blocked }
        down.flags = []; up.flags = []
        LockScreenWake.wake(post: post)
        func noTakeover() -> Bool {
            let after = physicalInput()
            return after.available && !after.held && !after.heldAtMac && Self.canPostEvents && after.lastEvent == before.lastEvent
        }
        return performPreparedTextAndReturn(postText: {
            for index in stride(from: 0, to: textEvents.count, by: 2) {
                guard noTakeover() else { return false }
                post(textEvents[index]); post(textEvents[index + 1])
            }
            return true
        }, mayPostReturn: noTakeover, postReturn: { post(down); post(up) })
    }

    /// Cleanup must not warp the person's cursor back to the remote session's last pointer location.
    public func releaseHeld(_ event: InputEvent) {
        if case .button(_, isDown: false) = event, let current = CGEvent(source: nil)?.location {
            state.withLockUnchecked { $0.location = current }
        }
        inject(event)
    }

    fileprivate func post(_ event: CGEvent?) {
        event?.setIntegerValueField(.eventSourceUserData, value: LocalInputMonitor.injectionMarker)
        event?.post(tap: .cghidEventTap)
    }

    private func cgButton(_ button: MouseButton) -> CGMouseButton {
        switch button {
        case .left: .left
        case .right: .right
        case .middle: .center
        }
    }

    private func flags(_ modifiers: KeyModifiers) -> CGEventFlags {
        var flags: CGEventFlags = []
        if modifiers.contains(.shift) { flags.insert(.maskShift) }
        if modifiers.contains(.control) { flags.insert(.maskControl) }
        if modifiers.contains(.option) { flags.insert(.maskAlternate) }
        if modifiers.contains(.command) { flags.insert(.maskCommand) }
        if modifiers.contains(.function) { flags.insert(.maskSecondaryFn) }
        // iOS may consume Caps Lock for its own IME. Capitalization comes from the acknowledged Mac session state,
        // rather than the phone's unrelated alphaShift flag. The physical Mac's lock state is left alone.
        if remoteCapsLock { flags.insert(.maskAlphaShift) }
        return flags
    }
}

/// Wakes a sleeping display and the lock screen's password field before typing into it: a declared user activity
/// turns the display on, and a lone Shift press (which types nothing) brings the field up from the clock face.
enum LockScreenWake {
    static func wake(post: (CGEvent?) -> Void, sleep: (Duration) -> Void = { Thread.sleep(forTimeInterval: Double($0.components.seconds) + Double($0.components.attoseconds) / 1e18) }) {
        let asleep = CGDisplayIsAsleep(CGMainDisplayID()) != 0
        var assertion: IOPMAssertionID = 0
        if IOPMAssertionDeclareUserActivity("AgentsToZ Screen lock screen" as CFString, kIOPMUserActiveLocal, &assertion) == kIOReturnSuccess {
            IOPMAssertionRelease(assertion)
        }
        if asleep { sleep(.milliseconds(700)) }
        let source = CGEventSource(stateID: .hidSystemState)
        for isDown in [true, false] {
            let shift = CGEvent(keyboardEventSource: source, virtualKey: 0x38, keyDown: isDown)
            shift?.flags = isDown ? .maskShift : []
            post(shift)
        }
        sleep(.milliseconds(asleep ? 500 : 250))
    }
}

/// Which key (and Shift) types each character in the ASCII-capable layout the lock screen's password field uses.
struct LockScreenKeys {
    struct Stroke: Equatable { let code: CGKeyCode; let shift: Bool }
    private var table: [Character: Stroke] = [:]
    subscript(character: Character) -> Stroke? { table[character] }

    init(table: [Character: Stroke]) { self.table = table }

    /// From the current ASCII-capable keyboard layout; US ANSI positions when the system gives none.
    static func current() -> LockScreenKeys {
        if let source = TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue(),
           let raw = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) {
            let data = Unmanaged<CFData>.fromOpaque(raw).takeUnretainedValue() as Data
            let keys = data.withUnsafeBytes { bytes -> LockScreenKeys? in
                guard let layout = bytes.baseAddress?.assumingMemoryBound(to: UCKeyboardLayout.self) else { return nil }
                return from { code, shift in translate(layout, code: code, shift: shift) }
            }
            if let keys, keys.table.count >= 80 { return keys }
        }
        return usANSI
    }

    /// The first key (lowest code) that types each printable ASCII character, unshifted before shifted.
    static func from(_ type: (CGKeyCode, Bool) -> String?) -> LockScreenKeys {
        var table: [Character: Stroke] = [:]
        for shift in [false, true] {
            for code in CGKeyCode(0)..<CGKeyCode(51) {
                guard let typed = type(code, shift), typed.count == 1, let character = typed.first,
                      let ascii = character.asciiValue, (0x20...0x7E).contains(ascii), table[character] == nil else { continue }
                table[character] = Stroke(code: code, shift: shift)
            }
        }
        table[" "] = Stroke(code: 0x31, shift: false)
        return LockScreenKeys(table: table)
    }

    private static func translate(_ layout: UnsafePointer<UCKeyboardLayout>, code: CGKeyCode, shift: Bool) -> String? {
        var dead: UInt32 = 0
        var length = 0
        var chars = [UniChar](repeating: 0, count: 4)
        let modifiers: UInt32 = shift ? UInt32(shiftKey >> 8) & 0xFF : 0
        let status = UCKeyTranslate(layout, code, UInt16(kUCKeyActionDown), modifiers, UInt32(LMGetKbdType()),
                                    OptionBits(kUCKeyTranslateNoDeadKeysBit), &dead, chars.count, &length, &chars)
        guard status == noErr, length > 0 else { return nil }
        return String(utf16CodeUnits: chars, count: length)
    }

    /// US ANSI: the layout the field falls back to when the system names no ASCII-capable layout.
    static let usANSI: LockScreenKeys = {
        let rows: [(CGKeyCode, String, String)] = [
            (0x00, "a", "A"), (0x01, "s", "S"), (0x02, "d", "D"), (0x03, "f", "F"), (0x04, "h", "H"), (0x05, "g", "G"),
            (0x06, "z", "Z"), (0x07, "x", "X"), (0x08, "c", "C"), (0x09, "v", "V"), (0x0B, "b", "B"), (0x0C, "q", "Q"),
            (0x0D, "w", "W"), (0x0E, "e", "E"), (0x0F, "r", "R"), (0x10, "y", "Y"), (0x11, "t", "T"), (0x12, "1", "!"),
            (0x13, "2", "@"), (0x14, "3", "#"), (0x15, "4", "$"), (0x16, "6", "^"), (0x17, "5", "%"), (0x18, "=", "+"),
            (0x19, "9", "("), (0x1A, "7", "&"), (0x1B, "-", "_"), (0x1C, "8", "*"), (0x1D, "0", ")"), (0x1E, "]", "}"),
            (0x1F, "o", "O"), (0x20, "u", "U"), (0x21, "[", "{"), (0x22, "i", "I"), (0x23, "p", "P"), (0x25, "l", "L"),
            (0x26, "j", "J"), (0x27, "'", "\""), (0x28, "k", "K"), (0x29, ";", ":"), (0x2A, "\\", "|"), (0x2B, ",", "<"),
            (0x2C, "/", "?"), (0x2D, "n", "N"), (0x2E, "m", "M"), (0x2F, ".", ">"), (0x32, "`", "~"),
        ]
        return from { code, shift in
            rows.first { $0.0 == code }.map { shift ? $0.2 : $0.1 }
        }
    }()
}
#endif
