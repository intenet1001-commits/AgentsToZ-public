//! 「로그인할 때 자동으로 열기」 for the main app (SMAppService.mainApp, macOS 13+). 연중무휴 is remembered in app data and
//! comes back when the app starts, so after a reboot it only comes back if the app opens at login. Starting 연중무휴
//! therefore turns this on when it is off. It stays a setting of its own: 「지금 퇴근」, a timed session and re-applying a
//! running 연중무휴 never change it, and the person can turn it off at any time.

/// What the system reports. `Approval`: registered, but the person still has to allow it in System Settings.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum State { Unsupported, Off, On, Approval }
impl State {
    pub(super) fn name(self) -> &'static str {
        match self { State::Unsupported => "unsupported", State::Off => "off", State::On => "on", State::Approval => "approval" }
    }
}

/// The system side, so the rules below are tested without touching this Mac's Login Items.
pub(crate) trait System: Send + Sync {
    fn status(&self) -> State;
    /** Registers (`true`) or unregisters, and returns what the system reports afterwards. */
    fn set(&self, on: bool) -> Result<State, String>;
    /** Asks System Settings to show Login Items. `false` when there is nothing to show here. */
    fn open_settings(&self) -> bool;
}

/// What the person sees: the system's state and, while it still describes that state, why the last change failed.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Seen { pub state: State, pub error: Option<String> }
impl Seen {
    pub fn unknown() -> Self { Self { state: State::Unsupported, error: None } }
    /** A fresh reading. A different state means the old error no longer applies. Returns whether anything changed. */
    pub fn observe(&mut self, state: State) -> bool {
        if self.state == state { return false; }
        *self = Self { state, error: None }; true
    }
}

/// Starting 연중무휴 registers only from `Off`: `On` needs nothing, and `Approval` is already registered — asking again
/// would not help and could repeat for ever, so it is shown instead. `Unsupported` (Windows, `tauri dev`) is left alone.
pub(super) fn should_register(state: State) -> bool { state == State::Off }

/// The login-item step of starting 연중무휴. Never fails the start: a refusal is shown next to the state.
pub(super) fn on_always_on_start(system: &dyn System) -> Seen {
    let state = system.status();
    if !should_register(state) { return Seen { state, error: None }; }
    match system.set(true) {
        Ok(state) => Seen { state, error: None },
        Err(error) => Seen { state: system.status(), error: Some(format!("Mac을 다시 켤 때 앱을 자동으로 열도록 하지 못했어요: {error}")) },
    }
}

/// The person's own switch, separate from work mode.
pub(super) fn change(system: &dyn System, on: bool) -> Result<Seen, String> {
    if system.status() == State::Unsupported { return Err(UNSUPPORTED.into()); }
    Ok(match system.set(on) {
        Ok(state) => Seen { state, error: None },
        Err(error) => Seen { state: system.status(), error: Some(format!("로그인 항목을 바꾸지 못했어요: {error}")) },
    })
}
pub(super) const UNSUPPORTED: &str = "로그인할 때 자동으로 열기는 설치된 Mac 앱(macOS 13 이상)에서만 바꿀 수 있어요.";

pub(super) struct Native;
#[cfg(target_os = "macos")]
mod platform {
    use super::State;
    extern "C" {
        fn agentstoz_login_item_status() -> i32;
        fn agentstoz_login_item_set(on: bool, message: *mut u8, capacity: usize) -> i32;
        fn agentstoz_login_item_open_settings() -> bool;
    }
    fn state(code: i32) -> State {
        match code { 1 => State::Off, 2 => State::On, 3 => State::Approval, _ => State::Unsupported }
    }
    impl super::System for super::Native {
        fn status(&self) -> State { state(unsafe { agentstoz_login_item_status() }) }
        fn set(&self, on: bool) -> Result<State, String> {
            let mut message = [0u8; 512];
            let code = unsafe { agentstoz_login_item_set(on, message.as_mut_ptr(), message.len()) };
            if code >= 0 { return Ok(state(code)); }
            let end = message.iter().position(|&b| b == 0).unwrap_or(message.len());
            // A cut at the buffer's end can split one character; the lossy decode marks it instead of failing.
            Err(String::from_utf8_lossy(&message[..end]).trim_end_matches('\u{FFFD}').trim().to_string())
        }
        fn open_settings(&self) -> bool { unsafe { agentstoz_login_item_open_settings() } }
    }
}
#[cfg(not(target_os = "macos"))]
impl System for Native {
    fn status(&self) -> State { State::Unsupported }
    fn set(&self, _: bool) -> Result<State, String> { Err(UNSUPPORTED.into()) }
    fn open_settings(&self) -> bool { false }
}

#[cfg(test)]
pub(super) mod fake {
    use super::*;
    use std::sync::{atomic::{AtomicUsize, Ordering::SeqCst}, Mutex};
    /// A Login Items list that is one value. `after_register` is what the system reports once registered
    /// (`Approval` when the person once turned the app off in System Settings); `refuse` makes every change fail.
    pub(crate) struct Fake { pub state: Mutex<State>, pub after_register: Mutex<State>, pub refuse: Mutex<Option<String>>,
        pub registers: AtomicUsize, pub unregisters: AtomicUsize, pub opened: AtomicUsize }
    impl Fake {
        pub fn new(state: State) -> Self {
            Self { state: Mutex::new(state), after_register: Mutex::new(State::On), refuse: Mutex::new(None),
                registers: AtomicUsize::new(0), unregisters: AtomicUsize::new(0), opened: AtomicUsize::new(0) }
        }
        pub fn calls(&self) -> (usize, usize) { (self.registers.load(SeqCst), self.unregisters.load(SeqCst)) }
    }
    impl System for Fake {
        fn status(&self) -> State { *self.state.lock().unwrap() }
        fn set(&self, on: bool) -> Result<State, String> {
            if *self.state.lock().unwrap() == State::Unsupported { return Err(UNSUPPORTED.into()); }
            (if on { &self.registers } else { &self.unregisters }).fetch_add(1, SeqCst);
            if let Some(error) = self.refuse.lock().unwrap().clone() { return Err(error); }
            let next = if on { *self.after_register.lock().unwrap() } else { State::Off };
            *self.state.lock().unwrap() = next; Ok(next)
        }
        fn open_settings(&self) -> bool {
            if *self.state.lock().unwrap() == State::Unsupported { return false; }
            self.opened.fetch_add(1, SeqCst); true
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{fake::Fake, *};
    #[test]
    fn starting_always_on_registers_only_from_off() {
        let off = Fake::new(State::Off);
        assert_eq!(on_always_on_start(&off), Seen { state: State::On, error: None });
        assert_eq!(off.calls(), (1, 0));
        // Already on: nothing to do. Waiting for approval: shown, never asked again.
        for state in [State::On, State::Approval, State::Unsupported] {
            let system = Fake::new(state);
            for _ in 0..3 { assert_eq!(on_always_on_start(&system), Seen { state, error: None }); }
            assert_eq!(system.calls(), (0, 0), "{state:?}");
        }
        // Registered, but macOS wants the person's approval first (they once turned it off in System Settings).
        let pending = Fake::new(State::Off); *pending.after_register.lock().unwrap() = State::Approval;
        assert_eq!(on_always_on_start(&pending).state, State::Approval);
        assert_eq!(on_always_on_start(&pending).state, State::Approval);
        assert_eq!(pending.calls(), (1, 0), "a pending approval is not registered again");
    }
    #[test]
    fn a_refused_registration_is_reported_not_thrown() {
        let system = Fake::new(State::Off); *system.refuse.lock().unwrap() = Some("Operation not permitted".into());
        let seen = on_always_on_start(&system);
        assert_eq!(seen.state, State::Off); assert!(seen.error.unwrap().contains("Operation not permitted"));
    }
    #[test]
    fn the_person_switches_it_and_unsupported_says_so() {
        let system = Fake::new(State::On);
        assert_eq!(change(&system, false).unwrap(), Seen { state: State::Off, error: None });
        assert_eq!(change(&system, true).unwrap(), Seen { state: State::On, error: None });
        assert_eq!(system.calls(), (1, 1));
        *system.refuse.lock().unwrap() = Some("denied".into());
        let failed = change(&system, false).unwrap(); assert_eq!(failed.state, State::On); assert!(failed.error.unwrap().contains("denied"));
        assert_eq!(change(&Fake::new(State::Unsupported), true).unwrap_err(), UNSUPPORTED);
    }
    #[test]
    fn a_new_reading_clears_an_error_only_when_the_state_moved() {
        let mut seen = Seen { state: State::Off, error: Some("denied".into()) };
        assert!(!seen.observe(State::Off)); assert!(seen.error.is_some(), "still off: the reason still applies");
        assert!(seen.observe(State::On)); assert_eq!(seen, Seen { state: State::On, error: None });
        assert_eq!(State::Approval.name(), "approval"); assert_eq!(Seen::unknown().state.name(), "unsupported");
    }
    /** `cargo test` runs a bare executable, not an app bundle: the real bridge must refuse to register it. */
    #[test]
    fn the_test_binary_is_never_a_login_item() {
        let native = Native;
        assert_eq!(native.status(), State::Unsupported);
        assert_eq!(change(&native, true).unwrap_err(), UNSUPPORTED);
        assert!(!native.open_settings());
    }
}
