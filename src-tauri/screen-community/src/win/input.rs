//! Remote input on Windows (`InputInjector.swift` on the Mac) and the person's own input (`LocalPriority`'s monitor).
//!
//! - Pointer fractions map onto the shared monitor, posted as absolute virtual-desktop moves.
//! - Scroll arrives in the Mac's pixel units (wheel1 = dy, up positive; wheel2 = dx, left positive). One Windows wheel
//!   notch (120) is about 50 px, so deltas are scaled by 2.4 and the remainder carried; horizontal is negated.
//! - Keys arrive as macOS virtual key codes with modifier bits. The modifier bits are the truth: before each key the
//!   injected Shift/Ctrl/Alt are brought to match them (⌘ and Control both become Ctrl, Option becomes Alt), so a
//!   modifier key's own event only changes that state.
//! - Text is typed as Unicode key events.
//!
//! Every injected event carries [`MARKER`] and the hooks ignore injected events, so the session never mistakes its
//! own input for the person's.

use std::collections::BTreeSet;
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::Instant;

use windows_sys::Win32::Foundation::{LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Threading::GetCurrentThreadId;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::*;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

use super::desktop::{self, Monitor};
use crate::media::{modifiers, InputEvent, MouseButton};
use crate::session::{Injector, PhysicalInput, PhysicalSnapshot};

/// `dwExtraInfo` on every event this host injects ("ATZS").
pub const MARKER: usize = 0x4154_5A53;
const WHEEL_PER_PIXEL: f64 = 120.0 / 50.0;

/// The Windows virtual key for a macOS virtual key code (ANSI layout), and whether it is an extended key.
pub fn virtual_key(code: u16) -> Option<(u16, bool)> {
    let vk: u16 = match code {
        0x00 => b'A' as u16,
        0x01 => b'S' as u16,
        0x02 => b'D' as u16,
        0x03 => b'F' as u16,
        0x04 => b'H' as u16,
        0x05 => b'G' as u16,
        0x06 => b'Z' as u16,
        0x07 => b'X' as u16,
        0x08 => b'C' as u16,
        0x09 => b'V' as u16,
        0x0B => b'B' as u16,
        0x0C => b'Q' as u16,
        0x0D => b'W' as u16,
        0x0E => b'E' as u16,
        0x0F => b'R' as u16,
        0x10 => b'Y' as u16,
        0x11 => b'T' as u16,
        0x12 => b'1' as u16,
        0x13 => b'2' as u16,
        0x14 => b'3' as u16,
        0x15 => b'4' as u16,
        0x16 => b'6' as u16,
        0x17 => b'5' as u16,
        0x18 => VK_OEM_PLUS,
        0x19 => b'9' as u16,
        0x1A => b'7' as u16,
        0x1B => VK_OEM_MINUS,
        0x1C => b'8' as u16,
        0x1D => b'0' as u16,
        0x1E => VK_OEM_6,
        0x1F => b'O' as u16,
        0x20 => b'U' as u16,
        0x21 => VK_OEM_4,
        0x22 => b'I' as u16,
        0x23 => b'P' as u16,
        0x24 => VK_RETURN,
        0x25 => b'L' as u16,
        0x26 => b'J' as u16,
        0x27 => VK_OEM_7,
        0x28 => b'K' as u16,
        0x29 => VK_OEM_1,
        0x2A => VK_OEM_5,
        0x2B => VK_OEM_COMMA,
        0x2C => VK_OEM_2,
        0x2D => b'N' as u16,
        0x2E => b'M' as u16,
        0x2F => VK_OEM_PERIOD,
        0x30 => VK_TAB,
        0x31 => VK_SPACE,
        0x32 => VK_OEM_3,
        0x33 => VK_BACK,
        0x35 => VK_ESCAPE,
        0x39 => VK_CAPITAL,
        0x40 => VK_F17,
        0x41 => VK_DECIMAL,
        0x43 => VK_MULTIPLY,
        0x45 => VK_ADD,
        0x47 => VK_CLEAR,
        0x48 => VK_VOLUME_UP,
        0x49 => VK_VOLUME_DOWN,
        0x4A => VK_VOLUME_MUTE,
        0x4B => VK_DIVIDE,
        0x4C => VK_RETURN,
        0x4E => VK_SUBTRACT,
        0x4F => VK_F18,
        0x50 => VK_F19,
        0x52 => VK_NUMPAD0,
        0x53 => VK_NUMPAD1,
        0x54 => VK_NUMPAD2,
        0x55 => VK_NUMPAD3,
        0x56 => VK_NUMPAD4,
        0x57 => VK_NUMPAD5,
        0x58 => VK_NUMPAD6,
        0x59 => VK_NUMPAD7,
        0x5A => VK_F20,
        0x5B => VK_NUMPAD8,
        0x5C => VK_NUMPAD9,
        0x5F => VK_SEPARATOR,
        0x60 => VK_F5,
        0x61 => VK_F6,
        0x62 => VK_F7,
        0x63 => VK_F3,
        0x64 => VK_F8,
        0x65 => VK_F9,
        // The Mac's 한자/영문 (Lang2) and 한/영 (Lang1) keys.
        0x66 => VK_HANJA,
        0x68 => VK_HANGUL,
        0x67 => VK_F11,
        0x69 => VK_F13,
        0x6A => VK_F16,
        0x6B => VK_F14,
        0x6D => VK_F10,
        0x6E => VK_APPS,
        0x6F => VK_F12,
        0x71 => VK_F15,
        0x72 => VK_INSERT,
        0x73 => VK_HOME,
        0x74 => VK_PRIOR,
        0x75 => VK_DELETE,
        0x76 => VK_F4,
        0x77 => VK_END,
        0x78 => VK_F2,
        0x79 => VK_NEXT,
        0x7A => VK_F1,
        0x7B => VK_LEFT,
        0x7C => VK_RIGHT,
        0x7D => VK_DOWN,
        0x7E => VK_UP,
        _ => return None,
    };
    let extended = matches!(code, 0x4B | 0x4C | 0x6E | 0x72..=0x79 | 0x7B..=0x7E);
    Some((vk, extended))
}

/// The macOS modifier keys, which change state only through their event's modifier bits.
pub fn is_modifier_key(code: u16) -> bool {
    matches!(code, 0x36..=0x3F)
}

/// Which Windows modifiers the bits ask for: Shift, Ctrl (⌘ or Control), Alt (Option).
pub fn wanted_modifiers(bits: u8) -> [bool; 3] {
    [bits & modifiers::SHIFT != 0, bits & (modifiers::COMMAND | modifiers::CONTROL) != 0, bits & modifiers::OPTION != 0]
}

const MODIFIER_KEYS: [u16; 3] = [VK_LSHIFT, VK_LCONTROL, VK_LMENU];

fn key_input(vk: u16, scan: u16, flags: u32) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: MARKER } },
    }
}

fn mouse_input(dx: i32, dy: i32, data: i32, flags: u32) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 { mi: MOUSEINPUT { dx, dy, mouseData: data as u32, dwFlags: flags, time: 0, dwExtraInfo: MARKER } },
    }
}

fn send(inputs: &[INPUT]) {
    if !inputs.is_empty() {
        unsafe { SendInput(inputs.len() as u32, inputs.as_ptr(), std::mem::size_of::<INPUT>() as i32) };
    }
}

fn vk_event(vk: u16, extended: bool, down: bool) -> INPUT {
    let scan = unsafe { MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) } as u16;
    let mut flags = if down { 0 } else { KEYEVENTF_KEYUP };
    if extended {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    key_input(vk, scan, flags)
}

/// SendInput onto one shared monitor.
pub struct SendInputInjector {
    monitor: Monitor,
    modifiers: [bool; 3],
    wheel: (f64, f64),
}

impl SendInputInjector {
    pub fn new(display: u8) -> Self {
        let monitor = desktop::monitors().get(display as usize).copied().unwrap_or_else(desktop::primary);
        SendInputInjector { monitor, modifiers: [false; 3], wheel: (0.0, 0.0) }
    }

    fn match_modifiers(&mut self, bits: u8, out: &mut Vec<INPUT>) {
        let wanted = wanted_modifiers(bits);
        for i in 0..3 {
            if wanted[i] != self.modifiers[i] {
                out.push(vk_event(MODIFIER_KEYS[i], false, wanted[i]));
                self.modifiers[i] = wanted[i];
            }
        }
    }

    fn absolute(&self, x: f64, y: f64) -> (i32, i32) {
        let r = self.monitor.rect;
        let px = r.left as f64 + x.clamp(0.0, 1.0) * ((r.right - r.left - 1).max(0)) as f64;
        let py = r.top as f64 + y.clamp(0.0, 1.0) * ((r.bottom - r.top - 1).max(0)) as f64;
        let v = desktop::virtual_screen();
        let (w, h) = (((v.right - v.left - 1).max(1)) as f64, ((v.bottom - v.top - 1).max(1)) as f64);
        (((px - v.left as f64) * 65535.0 / w).round() as i32, ((py - v.top as f64) * 65535.0 / h).round() as i32)
    }
}

impl Injector for SendInputInjector {
    fn inject(&mut self, event: &InputEvent) {
        let mut out = Vec::new();
        match event {
            InputEvent::PointerMove { x, y } => {
                let (dx, dy) = self.absolute(*x, *y);
                out.push(mouse_input(dx, dy, 0, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK));
            }
            InputEvent::Button { button, down } => {
                let flags = match (button, down) {
                    (MouseButton::Left, true) => MOUSEEVENTF_LEFTDOWN,
                    (MouseButton::Left, false) => MOUSEEVENTF_LEFTUP,
                    (MouseButton::Right, true) => MOUSEEVENTF_RIGHTDOWN,
                    (MouseButton::Right, false) => MOUSEEVENTF_RIGHTUP,
                    (MouseButton::Middle, true) => MOUSEEVENTF_MIDDLEDOWN,
                    (MouseButton::Middle, false) => MOUSEEVENTF_MIDDLEUP,
                };
                out.push(mouse_input(0, 0, 0, flags));
            }
            InputEvent::Scroll { dx, dy } => {
                let (v, h) = wheel_steps(&mut self.wheel, *dx, *dy);
                if v != 0 {
                    out.push(mouse_input(0, 0, v, MOUSEEVENTF_WHEEL));
                }
                if h != 0 {
                    out.push(mouse_input(0, 0, h, MOUSEEVENTF_HWHEEL));
                }
            }
            InputEvent::Key { code, down, modifiers } => {
                self.match_modifiers(*modifiers, &mut out);
                if !is_modifier_key(*code) {
                    if let Some((vk, extended)) = virtual_key(*code) {
                        out.push(vk_event(vk, extended, *down));
                    }
                }
            }
            InputEvent::Text(text) | InputEvent::TextAndReturn { text, .. } => {
                self.match_modifiers(0, &mut out);
                for unit in text.encode_utf16() {
                    out.push(key_input(0, unit, KEYEVENTF_UNICODE));
                    out.push(key_input(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
                }
            }
        }
        send(&out);
    }

    fn set_display(&mut self, index: u8) {
        if let Some(m) = desktop::monitors().get(index as usize) {
            self.monitor = *m;
        }
    }

    fn pointer_position(&self) -> Option<(u16, u16)> {
        let mut p = POINT { x: 0, y: 0 };
        if unsafe { GetCursorPos(&mut p) } == 0 {
            return None;
        }
        pointer_fraction(self.monitor.rect, p)
    }
}

impl Drop for SendInputInjector {
    fn drop(&mut self) {
        let mut out = Vec::new();
        self.match_modifiers(0, &mut out);
        send(&out);
    }
}

/// The pointer as 16-bit fractions of `rect`, or `None` when it is on another monitor.
pub fn pointer_fraction(rect: RECT, p: POINT) -> Option<(u16, u16)> {
    if p.x < rect.left || p.x >= rect.right || p.y < rect.top || p.y >= rect.bottom {
        return None;
    }
    let f = |v: i32, lo: i32, hi: i32| (((v - lo) as f64 / ((hi - lo - 1).max(1)) as f64) * 65535.0).round().clamp(0.0, 65535.0) as u16;
    Some((f(p.x, rect.left, rect.right), f(p.y, rect.top, rect.bottom)))
}

/// Whole wheel units for accumulated Mac pixel deltas: (vertical, horizontal). Up stays positive; the Mac's
/// left-positive horizontal becomes Windows' right-positive.
pub fn wheel_steps(carry: &mut (f64, f64), dx: f64, dy: f64) -> (i32, i32) {
    carry.0 += dy * WHEEL_PER_PIXEL;
    carry.1 += -dx * WHEEL_PER_PIXEL;
    let v = carry.0.trunc();
    let h = carry.1.trunc();
    carry.0 -= v;
    carry.1 -= h;
    (v as i32, h as i32)
}

// MARK: - The person's own input

#[derive(Default)]
struct Seen {
    last: Option<Instant>,
    keys: BTreeSet<u32>,
    buttons: u8,
    running: bool,
}

fn seen() -> &'static Mutex<Seen> {
    static SEEN: OnceLock<Mutex<Seen>> = OnceLock::new();
    SEEN.get_or_init(Default::default)
}

unsafe extern "system" fn keyboard_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        let k = &*(lparam as *const KBDLLHOOKSTRUCT);
        if k.flags & LLKHF_INJECTED == 0 {
            let mut s = seen().lock().unwrap_or_else(|e| e.into_inner());
            s.last = Some(Instant::now());
            match wparam as u32 {
                WM_KEYDOWN | WM_SYSKEYDOWN => {
                    s.keys.insert(k.vkCode);
                }
                _ => {
                    s.keys.remove(&k.vkCode);
                }
            }
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}

unsafe extern "system" fn mouse_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        let m = &*(lparam as *const MSLLHOOKSTRUCT);
        if m.flags & LLMHF_INJECTED == 0 {
            let mut s = seen().lock().unwrap_or_else(|e| e.into_inner());
            s.last = Some(Instant::now());
            let bit = |b: u8| 1u8 << b;
            match wparam as u32 {
                WM_LBUTTONDOWN => s.buttons |= bit(0),
                WM_LBUTTONUP => s.buttons &= !bit(0),
                WM_RBUTTONDOWN => s.buttons |= bit(1),
                WM_RBUTTONUP => s.buttons &= !bit(1),
                WM_MBUTTONDOWN => s.buttons |= bit(2),
                WM_MBUTTONUP => s.buttons &= !bit(2),
                _ => {}
            }
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}

/// The person at this PC, seen by low-level hooks on their own thread. Hooks see only this session's desktop; while
/// another desktop has input (a UAC prompt, the lock screen) the monitor reports secure input.
pub struct HookMonitor {
    thread: u32,
    available: bool,
}

impl HookMonitor {
    /// Installs the hooks once per process. Later calls share them.
    pub fn start() -> Arc<Self> {
        static MONITOR: OnceLock<Arc<HookMonitor>> = OnceLock::new();
        MONITOR
            .get_or_init(|| {
                let (tx, rx) = std::sync::mpsc::channel();
                thread::Builder::new()
                    .name("agentstoz-screen-input-hooks".into())
                    .spawn(move || unsafe {
                        let module = GetModuleHandleW(std::ptr::null());
                        let k = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_hook), module, 0);
                        let m = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook), module, 0);
                        let ok = !k.is_null() && !m.is_null();
                        seen().lock().unwrap_or_else(|e| e.into_inner()).running = ok;
                        let _ = tx.send((GetCurrentThreadId(), ok));
                        let mut msg: MSG = std::mem::zeroed();
                        while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {}
                        UnhookWindowsHookEx(k);
                        UnhookWindowsHookEx(m);
                        seen().lock().unwrap_or_else(|e| e.into_inner()).running = false;
                    })
                    .ok();
                let (thread, available) = rx.recv().unwrap_or((0, false));
                Arc::new(HookMonitor { thread, available })
            })
            .clone()
    }
}

impl PhysicalInput for HookMonitor {
    fn snapshot(&self) -> PhysicalSnapshot {
        let s = seen().lock().unwrap_or_else(|e| e.into_inner());
        PhysicalSnapshot {
            available: self.available && s.running && self.thread != 0,
            last_event: s.last,
            held: !s.keys.is_empty() || s.buttons != 0,
            secure_input: !desktop::input_desktop_is_default(),
            held_at_host: false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mac_key_codes_map_to_windows_keys() {
        assert_eq!(virtual_key(0x00), Some((b'A' as u16, false)));
        assert_eq!(virtual_key(0x24), Some((VK_RETURN, false)));
        assert_eq!(virtual_key(0x4C), Some((VK_RETURN, true)), "keypad enter is extended");
        assert_eq!(virtual_key(0x33), Some((VK_BACK, false)), "the Mac's delete is backspace");
        assert_eq!(virtual_key(0x75), Some((VK_DELETE, true)));
        assert_eq!(virtual_key(0x7B), Some((VK_LEFT, true)));
        assert_eq!(virtual_key(0x68), Some((VK_HANGUL, false)));
        assert_eq!(virtual_key(0x37), None, "⌘ changes state only through modifier bits");
        assert!(is_modifier_key(0x37) && is_modifier_key(0x3B) && !is_modifier_key(0x35));
        assert_eq!(wanted_modifiers(modifiers::COMMAND | modifiers::SHIFT), [true, true, false]);
        assert_eq!(wanted_modifiers(modifiers::CONTROL | modifiers::OPTION), [false, true, true]);
        assert_eq!(wanted_modifiers(modifiers::FUNCTION), [false, false, false]);
    }

    #[test]
    fn scroll_keeps_the_mac_direction_and_carries_fractions() {
        let mut carry = (0.0, 0.0);
        assert_eq!(wheel_steps(&mut carry, 0.0, 50.0), (120, 0), "50 px up is one notch up");
        assert_eq!(wheel_steps(&mut carry, 50.0, 0.0), (0, -120), "the Mac's left is Windows' negative");
        assert_eq!(wheel_steps(&mut carry, 0.0, 0.2), (0, 0));
        assert_eq!(wheel_steps(&mut carry, 0.0, 0.3), (1, 0), "remainders add up");
        assert_eq!(wheel_steps(&mut carry, 0.0, -50.0), (-119, 0), "the 0.2 carried from before counts");
    }

    #[test]
    fn the_pointer_is_reported_as_a_fraction_of_the_shared_monitor() {
        let r = RECT { left: 1920, top: 0, right: 3840, bottom: 1080 };
        assert_eq!(pointer_fraction(r, POINT { x: 1920, y: 0 }), Some((0, 0)));
        assert_eq!(pointer_fraction(r, POINT { x: 3839, y: 1079 }), Some((65535, 65535)));
        assert_eq!(pointer_fraction(r, POINT { x: 100, y: 10 }), None);
    }
}
