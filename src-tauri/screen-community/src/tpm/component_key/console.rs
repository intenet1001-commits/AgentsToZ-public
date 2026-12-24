//! The authority runs in session 0. Query the authenticated app's interactive session explicitly.
use std::mem::size_of;
use std::ptr::null_mut;
use std::sync::atomic::{AtomicU32, Ordering};

#[cfg(test)]
use windows_sys::Win32::Foundation::HANDLE;
use windows_sys::Win32::Foundation::{GetLastError, ERROR_ACCESS_DENIED, ERROR_INVALID_DATA};
#[cfg(test)]
use windows_sys::Win32::Security::{GetTokenInformation, TokenSessionId, TOKEN_QUERY};
use windows_sys::Win32::System::RemoteDesktop::{
    WTSActive, WTSClientProtocolType, WTSConnectState, WTSFreeMemory, WTSGetActiveConsoleSessionId,
    WTSQuerySessionInformationW, WTSSessionInfoEx, WTSINFOEXW, WTSINFOEX_LEVEL1_W,
    WTS_CONNECTSTATE_CLASS, WTS_INFO_CLASS, WTS_SESSIONSTATE_UNLOCK,
};
#[cfg(test)]
use windows_sys::Win32::System::Threading::OpenProcessToken;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    WTS_CONSOLE_CONNECT, WTS_CONSOLE_DISCONNECT, WTS_REMOTE_CONNECT, WTS_REMOTE_DISCONNECT,
    WTS_SESSION_LOCK, WTS_SESSION_LOGOFF, WTS_SESSION_LOGON, WTS_SESSION_REMOTE_CONTROL,
    WTS_SESSION_UNLOCK,
};

#[cfg(test)]
use super::ProcessToken;
use super::{rejected, AccessError};

const CONSOLE_PROTOCOL: u16 = 0;
const RPC_S_INVALID_TAG: u32 = 1733; // winerror.h
static OBSERVED_UNLOCK: AtomicU32 = AtomicU32::new(0);

fn observed_unlock(current: u32, event: u32, session: u32, active: u32) -> u32 {
    match event {
        // A console logon ends on the unlocked interactive desktop, so after a reboot the service
        // starts with the console's state instead of waiting for a separate lock and unlock.
        // Auto sign-in that locks right away (ARSO) follows with WTS_SESSION_LOCK, which clears it.
        WTS_SESSION_UNLOCK | WTS_SESSION_LOGON
            if session == active && session != 0 && session != u32::MAX =>
        {
            session
        }
        WTS_CONSOLE_CONNECT | WTS_CONSOLE_DISCONNECT => 0,
        WTS_SESSION_LOCK
        | WTS_SESSION_LOGOFF
        | WTS_SESSION_LOGON
        | WTS_REMOTE_CONNECT
        | WTS_REMOTE_DISCONNECT
        | WTS_SESSION_REMOTE_CONTROL
            if session == current =>
        {
            0
        }
        _ => current,
    }
}

/// Feed kernel session-change notifications from the authority service's SCM handler.
pub fn record_authority_session_change(event: u32, session: Option<u32>) {
    let Some(session) = session else {
        OBSERVED_UNLOCK.store(0, Ordering::SeqCst);
        return;
    };
    let active = unsafe { WTSGetActiveConsoleSessionId() };
    let _ = OBSERVED_UNLOCK.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |previous| {
        Some(observed_unlock(previous, event, session, active))
    });
}

#[cfg(test)]
fn process_session(process: HANDLE) -> Option<u32> {
    let mut token = null_mut();
    if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
        return None;
    }
    let token = ProcessToken(token);
    let mut session_id = 0u32;
    let mut bytes = 0;
    let read = unsafe {
        GetTokenInformation(
            token.0,
            TokenSessionId,
            std::ptr::addr_of_mut!(session_id).cast(),
            size_of::<u32>() as u32,
            &mut bytes,
        )
    };
    (read != 0 && bytes == size_of::<u32>() as u32).then_some(session_id)
}

struct SessionInfo {
    buffer: *mut u16,
    bytes: u32,
}

impl SessionInfo {
    fn query(session_id: u32, class: WTS_INFO_CLASS) -> Result<Self, u32> {
        let mut info = Self {
            buffer: null_mut(),
            bytes: 0,
        };
        let ok = unsafe {
            WTSQuerySessionInformationW(
                null_mut(),
                session_id,
                class,
                &mut info.buffer,
                &mut info.bytes,
            )
        };
        if ok == 0 {
            return Err(unsafe { GetLastError() });
        }
        if info.buffer.is_null() {
            return Err(ERROR_INVALID_DATA);
        }
        Ok(info)
    }
}

impl Drop for SessionInfo {
    fn drop(&mut self) {
        if !self.buffer.is_null() {
            unsafe { WTSFreeMemory(self.buffer.cast()) };
        }
    }
}

fn protocol(session_id: u32) -> Option<u16> {
    let info = SessionInfo::query(session_id, WTSClientProtocolType).ok()?;
    (info.bytes == size_of::<u16>() as u32).then(|| unsafe { info.buffer.read_unaligned() })
}

fn connection_state(session_id: u32) -> Result<WTS_CONNECTSTATE_CLASS, u32> {
    let info = SessionInfo::query(session_id, WTSConnectState)?;
    if info.bytes != size_of::<WTS_CONNECTSTATE_CLASS>() as u32 {
        return Err(ERROR_INVALID_DATA);
    }
    Ok(unsafe {
        info.buffer
            .cast::<WTS_CONNECTSTATE_CLASS>()
            .read_unaligned()
    })
}

fn has_current_unlock(
    session: u32,
    connection: Result<WTS_CONNECTSTATE_CLASS, u32>,
    observed: u32,
) -> bool {
    // The SCM unlock is scoped to the attached console and cleared on disconnect, lock or logoff.
    // The virtual account can read the local protocol even when this separate WTS query is denied.
    matches!(connection, Ok(WTSActive) | Err(ERROR_ACCESS_DENIED)) && observed == session
}

fn session_state(session_id: u32) -> Result<WTSINFOEX_LEVEL1_W, u32> {
    let info = SessionInfo::query(session_id, WTSSessionInfoEx)?;
    if info.bytes < size_of::<WTSINFOEXW>() as u32 {
        return Err(ERROR_INVALID_DATA);
    }
    let extended = unsafe { info.buffer.cast::<WTSINFOEXW>().read_unaligned() };
    if extended.Level != 1 {
        return Err(ERROR_INVALID_DATA);
    }
    Ok(unsafe { extended.Data.WTSInfoExLevel1 })
}

fn is_unlocked_console(
    session_id: u32,
    protocol: Option<u16>,
    state: Result<WTSINFOEX_LEVEL1_W, u32>,
    notified_unlock: impl FnOnce() -> bool,
) -> bool {
    protocol == Some(CONSOLE_PROTOCOL)
        && match state {
            Ok(state) => {
                state.SessionId == session_id
                    && state.SessionState == WTSActive
                    && state.SessionFlags as u32 == WTS_SESSIONSTATE_UNLOCK
            }
            // Windows cannot marshal the extended lock state for the virtual service account.
            Err(RPC_S_INVALID_TAG) => notified_unlock(),
            Err(_) => false,
        }
}

pub(super) fn require_unlocked_console(session: u32) -> Result<(), AccessError> {
    let active = unsafe { WTSGetActiveConsoleSessionId() };
    if active == 0
        || active == u32::MAX
        || session != active
        || !is_unlocked_console(active, protocol(active), session_state(active), || {
            has_current_unlock(
                active,
                connection_state(active),
                OBSERVED_UNLOCK.load(Ordering::SeqCst),
            )
        })
        || unsafe { WTSGetActiveConsoleSessionId() } != active
    {
        return Err(rejected("CONSOLE_SESSION"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::windows::io::{AsRawHandle, BorrowedHandle, FromRawHandle, OwnedHandle};
    use windows_sys::Win32::Storage::FileSystem::SYNCHRONIZE;
    use windows_sys::Win32::System::RemoteDesktop::{WTSDisconnected, WTS_SESSIONSTATE_LOCK};
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    #[test]
    fn console_policy_rejects_lock_disconnect_remote_protocol_and_unknown_state() {
        let mut state = WTSINFOEX_LEVEL1_W {
            SessionId: 4,
            SessionState: WTSActive,
            SessionFlags: WTS_SESSIONSTATE_UNLOCK as i32,
            ..Default::default()
        };
        let unused = || panic!("a definitive query must not consult notifications");
        assert!(is_unlocked_console(4, Some(0), Ok(state), unused));
        assert!(!is_unlocked_console(5, Some(0), Ok(state), unused));
        assert!(!is_unlocked_console(4, Some(2), Ok(state), unused));
        assert!(!is_unlocked_console(4, None, Ok(state), unused));
        assert!(!is_unlocked_console(
            4,
            Some(0),
            Err(ERROR_INVALID_DATA),
            unused
        ));
        state.SessionFlags = WTS_SESSIONSTATE_LOCK as i32;
        assert!(!is_unlocked_console(4, Some(0), Ok(state), unused));
        state.SessionFlags = -1;
        assert!(!is_unlocked_console(4, Some(0), Ok(state), unused));
        state.SessionFlags = WTS_SESSIONSTATE_UNLOCK as i32;
        state.SessionState = WTSDisconnected;
        assert!(!is_unlocked_console(4, Some(0), Ok(state), unused));
    }

    #[test]
    fn only_invalid_tag_on_a_local_connection_can_use_a_notification() {
        let tag = Err(RPC_S_INVALID_TAG);
        assert!(is_unlocked_console(4, Some(0), tag, || true));
        assert!(!is_unlocked_console(4, Some(0), tag, || false));
        let unused = || panic!("no fallback without local protocol and the observed error");
        assert!(!is_unlocked_console(4, None, tag, unused));
        assert!(!is_unlocked_console(4, Some(2), tag, unused));
        assert!(!is_unlocked_console(4, Some(0), Err(5), unused));
    }

    #[test]
    fn denied_connection_query_still_requires_the_active_consoles_unlock_notification() {
        assert!(has_current_unlock(4, Ok(WTSActive), 4));
        assert!(has_current_unlock(4, Err(ERROR_ACCESS_DENIED), 4));
        assert!(!has_current_unlock(4, Err(ERROR_ACCESS_DENIED), 0));
        assert!(!has_current_unlock(4, Err(ERROR_ACCESS_DENIED), 5));
        assert!(!has_current_unlock(4, Ok(WTSDisconnected), 4));
        assert!(!has_current_unlock(4, Err(ERROR_INVALID_DATA), 4));
    }

    #[test]
    fn unlock_notification_is_scoped_and_invalidated_by_console_changes() {
        assert_eq!(observed_unlock(0, WTS_SESSION_UNLOCK, 5, 4), 0);
        assert_eq!(observed_unlock(0, WTS_SESSION_UNLOCK, 0, 0), 0);
        assert_eq!(
            observed_unlock(0, WTS_SESSION_UNLOCK, u32::MAX, u32::MAX),
            0
        );
        let recorded = observed_unlock(0, WTS_SESSION_UNLOCK, 4, 4);
        assert_eq!(recorded, 4);
        // Console logon (after a reboot) is an unlocked desktop; a logon elsewhere is not.
        assert_eq!(observed_unlock(0, WTS_SESSION_LOGON, 4, 4), 4);
        assert_eq!(observed_unlock(0, WTS_SESSION_LOGON, 5, 4), 0);
        assert_eq!(observed_unlock(0, WTS_SESSION_LOGON, 0, 0), 0);
        assert_eq!(observed_unlock(recorded, WTS_SESSION_LOGON, 4, 5), 0);
        assert_eq!(
            observed_unlock(observed_unlock(0, WTS_SESSION_LOGON, 4, 4), WTS_SESSION_LOCK, 4, 4),
            0
        );
        assert_eq!(observed_unlock(recorded, WTS_SESSION_LOCK, 5, 4), 4);
        for event in [
            WTS_SESSION_LOCK,
            WTS_SESSION_LOGOFF,
            WTS_REMOTE_CONNECT,
            WTS_REMOTE_DISCONNECT,
            WTS_SESSION_REMOTE_CONTROL,
            WTS_CONSOLE_DISCONNECT,
        ] {
            assert_eq!(observed_unlock(recorded, event, 4, 4), 0);
        }
        assert_eq!(observed_unlock(recorded, WTS_CONSOLE_CONNECT, 5, 5), 0);
    }

    #[test]
    #[ignore = "requires a physical console login and a separate SSH test process"]
    fn native_console_policy_respects_observed_lock_state_and_rejects_ssh() {
        let console_pid: u32 = std::env::var("AGENTSTOZ_TEST_NATIVE_CONSOLE_PID")
            .unwrap()
            .parse()
            .unwrap();
        let unlocked = match std::env::var("AGENTSTOZ_TEST_NATIVE_CONSOLE_STATE").as_deref() {
            Ok("unlocked") => true,
            Ok("locked") => false,
            _ => panic!("Set the independently observed physical console state"),
        };
        let own = unsafe { BorrowedHandle::borrow_raw(GetCurrentProcess()) };
        let console = unsafe {
            OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE,
                0,
                console_pid,
            )
        };
        assert!(!console.is_null());
        let console = unsafe { OwnedHandle::from_raw_handle(console) };
        let active = unsafe { WTSGetActiveConsoleSessionId() };
        assert_eq!(process_session(console.as_raw_handle()), Some(active));
        assert_ne!(process_session(own.as_raw_handle()), Some(active));
        assert!(require_unlocked_console(process_session(own.as_raw_handle()).unwrap()).is_err());
        assert_eq!(
            require_unlocked_console(process_session(console.as_raw_handle()).unwrap()).is_ok(),
            unlocked
        );
    }
}
