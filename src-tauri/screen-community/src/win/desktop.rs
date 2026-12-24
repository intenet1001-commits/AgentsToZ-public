//! This PC's monitors, and the moments a session must end: the screen locks, the PC sleeps, or another user takes
//! the console (the Mac ends on lock and sleep the same way).

use windows_sys::Win32::Foundation::{LPARAM, RECT};
use windows_sys::Win32::Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO};
use windows_sys::Win32::System::RemoteDesktop::{
    WTSFreeMemory, WTSGetActiveConsoleSessionId, WTSQuerySessionInformationW, WTSSessionInfoEx, WTSINFOEXW, WTS_CURRENT_SERVER_HANDLE,
    WTS_CURRENT_SESSION, WTS_SESSIONSTATE_LOCK,
};
use windows_sys::Win32::System::StationsAndDesktops::{CloseDesktop, GetUserObjectInformationW, OpenInputDesktop, DESKTOP_READOBJECTS, UOI_NAME};
use windows_sys::Win32::System::RemoteDesktop::ProcessIdToSessionId;
use windows_sys::Win32::System::Threading::GetCurrentProcessId;
use windows_sys::Win32::System::WindowsProgramming::{QueryInterruptTime, QueryUnbiasedInterruptTime};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetSystemMetrics, MONITORINFOF_PRIMARY, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
};

#[derive(Clone, Copy)]
pub struct Monitor {
    pub handle: isize,
    pub rect: RECT,
    pub primary: bool,
}

unsafe extern "system" fn collect(monitor: HMONITOR, _: HDC, _: *mut RECT, data: LPARAM) -> i32 {
    let list = &mut *(data as *mut Vec<Monitor>);
    let mut info: MONITORINFO = std::mem::zeroed();
    info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
    if GetMonitorInfoW(monitor, &mut info) != 0 && list.len() < 16 {
        list.push(Monitor { handle: monitor as isize, rect: info.rcMonitor, primary: info.dwFlags & MONITORINFOF_PRIMARY != 0 });
    }
    1
}

/// The monitors in display order: the primary first, then left to right, top to bottom. At most 16.
pub fn monitors() -> Vec<Monitor> {
    let mut list: Vec<Monitor> = Vec::new();
    unsafe { EnumDisplayMonitors(std::ptr::null_mut(), std::ptr::null(), Some(collect), &mut list as *mut _ as LPARAM) };
    list.sort_by_key(|m| (!m.primary, m.rect.left, m.rect.top));
    list
}

pub fn primary() -> Monitor {
    monitors().into_iter().next().unwrap_or(Monitor { handle: 0, rect: virtual_screen(), primary: true })
}

pub fn virtual_screen() -> RECT {
    unsafe {
        let (x, y) = (GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN));
        RECT { left: x, top: y, right: x + GetSystemMetrics(SM_CXVIRTUALSCREEN), bottom: y + GetSystemMetrics(SM_CYVIRTUALSCREEN) }
    }
}

/// True while the person's own desktop ("Default") has input. A UAC prompt or the lock screen moves input to the
/// secure desktop, which this process can neither read nor inject into.
pub fn input_desktop_is_default() -> bool {
    unsafe {
        let desk = OpenInputDesktop(0, 0, DESKTOP_READOBJECTS);
        if desk.is_null() {
            return false;
        }
        let mut name = [0u16; 64];
        let mut needed = 0u32;
        let ok = GetUserObjectInformationW(desk, UOI_NAME, name.as_mut_ptr().cast(), (name.len() * 2) as u32, &mut needed) != 0;
        CloseDesktop(desk);
        let len = name.iter().position(|&c| c == 0).unwrap_or(name.len());
        ok && String::from_utf16_lossy(&name[..len]).eq_ignore_ascii_case("Default")
    }
}

/// Whether this session is locked; `None` when Windows does not say.
pub fn session_locked() -> Option<bool> {
    unsafe {
        let mut buffer: *mut u16 = std::ptr::null_mut();
        let mut bytes = 0u32;
        if WTSQuerySessionInformationW(WTS_CURRENT_SERVER_HANDLE, WTS_CURRENT_SESSION, WTSSessionInfoEx, &mut buffer, &mut bytes) == 0 || buffer.is_null() {
            return None;
        }
        let info = &*(buffer as *const WTSINFOEXW);
        let result = (info.Level == 1).then(|| info.Data.WTSInfoExLevel1.SessionFlags as u32 == WTS_SESSIONSTATE_LOCK);
        WTSFreeMemory(buffer.cast());
        result
    }
}

/// Whether this process's session owns the physical console (a fast user switch moves the console elsewhere).
pub fn console_is_ours() -> bool {
    unsafe {
        let mut own = 0u32;
        ProcessIdToSessionId(GetCurrentProcessId(), &mut own) != 0 && WTSGetActiveConsoleSessionId() == own
    }
}

fn sleep_time() -> u64 {
    // Interrupt time counts sleep; unbiased interrupt time does not. Both are in 100 ns units.
    let (mut all, mut awake) = (0u64, 0u64);
    unsafe {
        QueryInterruptTime(&mut all);
        QueryUnbiasedInterruptTime(&mut awake);
    }
    all.saturating_sub(awake)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Interruption {
    Locked,
    Slept,
    UserSwitched,
}

/// Watches for the lock screen, sleep and a user switch. Polled by the session's watcher thread.
pub struct Interruptions {
    slept: u64,
}

impl Default for Interruptions {
    fn default() -> Self {
        Interruptions { slept: sleep_time() }
    }
}

impl Interruptions {
    pub fn check(&mut self) -> Option<Interruption> {
        let slept = sleep_time();
        let grew = slept.saturating_sub(self.slept);
        self.slept = slept;
        if grew > 20_000_000 {
            return Some(Interruption::Slept); // more than two seconds asleep since the last check
        }
        if !console_is_ours() {
            return Some(Interruption::UserSwitched);
        }
        if session_locked() == Some(true) {
            return Some(Interruption::Locked);
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn this_pc_has_a_primary_monitor_first_and_an_unlocked_owned_console() {
        let list = monitors();
        assert!(!list.is_empty() && list[0].primary, "{} monitors", list.len());
        let v = virtual_screen();
        assert!(list.iter().all(|m| m.rect.left >= v.left && m.rect.right <= v.right));
        // Run from a signed-in desktop: the console is ours and nothing interrupts a fresh watch.
        if console_is_ours() && session_locked() == Some(false) {
            assert_eq!(Interruptions::default().check(), None);
        }
    }
}
