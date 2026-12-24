#[cfg(windows)]
#[path = "authority_registration/mod.rs"]
mod registration;

#[cfg(windows)]
fn main() -> std::process::ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let result = if args.is_empty() {
        service::dispatch()
    } else {
        registration::run(&args)
    };
    match result {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("Windows authority operation failed: {error}");
            std::process::ExitCode::FAILURE
        }
    }
}

#[cfg(not(windows))]
fn main() -> std::process::ExitCode {
    std::process::ExitCode::FAILURE
}

#[cfg(windows)]
mod service {
    use std::ffi::c_void;
    use std::io;
    use std::mem::size_of;
    use std::os::windows::io::{AsHandle, AsRawHandle, FromRawHandle, OwnedHandle};
    use std::time::{SystemTime, UNIX_EPOCH};

    use agentstoz_screen_community::access::Authority;
    use agentstoz_screen_community::tpm::{
        record_authority_session_change, AuthorityListener, AuthorityStartup,
        COMPONENT_AUTHORITY_SERVICE,
    };
    use agentstoz_screen_community::win::{image_identity::LockedExecutable, pipe_io::event};
    use windows_sys::Win32::Foundation::{
        ERROR_CALL_NOT_IMPLEMENTED, ERROR_SUCCESS, WAIT_OBJECT_0, WAIT_TIMEOUT,
    };
    use windows_sys::Win32::System::RemoteDesktop::WTSSESSION_NOTIFICATION;
    use windows_sys::Win32::System::Services::*;
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcessId, OpenProcess, SetEvent, WaitForSingleObject, PROCESS_QUERY_INFORMATION,
    };

    const START_HINT_MS: u32 = 25_000;
    const STOP_HINT_MS: u32 = 5_000;
    const ERROR_SERVICE_BOOTSTRAP: u32 = 1;

    fn service_name() -> Vec<u16> {
        COMPONENT_AUTHORITY_SERVICE
            .encode_utf16()
            .chain(Some(0))
            .collect()
    }

    pub fn dispatch() -> io::Result<()> {
        let mut name = service_name();
        let table = [
            SERVICE_TABLE_ENTRYW {
                lpServiceName: name.as_mut_ptr(),
                lpServiceProc: Some(service_main),
            },
            SERVICE_TABLE_ENTRYW::default(),
        ];
        if unsafe { StartServiceCtrlDispatcherW(table.as_ptr()) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    unsafe extern "system" fn control(
        code: u32,
        event_type: u32,
        event_data: *mut c_void,
        stop: *mut c_void,
    ) -> u32 {
        match code {
            SERVICE_CONTROL_STOP | SERVICE_CONTROL_SHUTDOWN => {
                if unsafe { SetEvent(stop) } == 0 {
                    return io::Error::last_os_error().raw_os_error().unwrap_or(1) as u32;
                }
                ERROR_SUCCESS
            }
            SERVICE_CONTROL_SESSIONCHANGE => {
                // The SCM owns this notification and keeps it live throughout the callback.
                let session = unsafe { event_data.cast::<WTSSESSION_NOTIFICATION>().as_ref() }
                    .filter(|event| event.cbSize == size_of::<WTSSESSION_NOTIFICATION>() as u32)
                    .map(|event| event.dwSessionId);
                record_authority_session_change(event_type, session);
                ERROR_SUCCESS
            }
            SERVICE_CONTROL_INTERROGATE => ERROR_SUCCESS,
            _ => ERROR_CALL_NOT_IMPLEMENTED,
        }
    }

    unsafe extern "system" fn service_main(_argc: u32, _argv: *mut *mut u16) {
        let Ok(stop) = event() else {
            return;
        };
        let name = service_name();
        let handle = unsafe {
            RegisterServiceCtrlHandlerExW(
                name.as_ptr(),
                Some(control),
                stop.as_raw_handle().cast_const(),
            )
        };
        if handle.is_null() {
            return;
        }
        if report(handle, status(SERVICE_START_PENDING, 0)).is_err() {
            return;
        }

        let result = std::panic::catch_unwind(|| run(handle, &stop));
        let code = match result {
            Ok(Ok(())) => ERROR_SUCCESS,
            Ok(Err(error)) => {
                eprintln!("Windows authority service stopped: {error}");
                ERROR_SERVICE_BOOTSTRAP
            }
            Err(_) => ERROR_SERVICE_BOOTSTRAP,
        };
        // SERVICE_STOPPED is reported once and after the listener and store have been dropped.
        let _ = report(handle, status(SERVICE_STOPPED, code));
    }

    fn status(state: u32, error: u32) -> SERVICE_STATUS {
        let wait_hint = match state {
            SERVICE_START_PENDING => START_HINT_MS,
            SERVICE_STOP_PENDING => STOP_HINT_MS,
            _ => 0,
        };
        SERVICE_STATUS {
            dwServiceType: SERVICE_WIN32_OWN_PROCESS,
            dwCurrentState: state,
            dwControlsAccepted: if state == SERVICE_RUNNING {
                SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN | SERVICE_ACCEPT_SESSIONCHANGE
            } else {
                0
            },
            dwWin32ExitCode: if error == 0 { ERROR_SUCCESS } else { 1066 },
            dwServiceSpecificExitCode: error,
            dwCheckPoint: u32::from(wait_hint != 0),
            dwWaitHint: wait_hint,
        }
    }

    fn report(handle: SERVICE_STATUS_HANDLE, status: SERVICE_STATUS) -> io::Result<()> {
        if unsafe { SetServiceStatus(handle, &status) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    fn deployment(value: Option<&str>) -> io::Result<Authority> {
        let invalid = || {
            io::Error::new(
                io::ErrorKind::InvalidData,
                "missing or invalid build-time community deployment",
            )
        };
        let value = value.ok_or_else(invalid)?;
        let value: serde_json::Value = serde_json::from_str(value).map_err(|_| invalid())?;
        let fields = agentstoz_screen_community::value::object(
            &value,
            &["origin", "issuerPublicKey", "profileId"],
        )
        .map_err(|_| invalid())?;
        Authority::new(
            fields["origin"].as_str().ok_or_else(invalid)?,
            fields["issuerPublicKey"].as_str().ok_or_else(invalid)?,
            fields["profileId"].as_str().ok_or_else(invalid)?,
        )
        .map_err(|_| invalid())
    }

    fn run(handle: SERVICE_STATUS_HANDLE, stop: &OwnedHandle) -> io::Result<()> {
        let authority = deployment(option_env!("AGENTSTOZ_COMMUNITY_CONFIG"))?;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .ok()
            .and_then(|time| u64::try_from(time.as_millis()).ok())
            .ok_or(io::ErrorKind::InvalidData)?;
        let mut registration = AuthorityStartup::open(authority.clone(), now).map_err(|_| {
            io::Error::new(
                io::ErrorKind::PermissionDenied,
                "protected authority registration unavailable",
            )
        })?;
        let executable = std::env::current_exe()?;
        let resources = executable.parent().ok_or(io::ErrorKind::InvalidData)?;
        if !resources
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.eq_ignore_ascii_case("resources"))
        {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let main = resources
            .parent()
            .ok_or(io::ErrorKind::InvalidData)?
            .join("app.exe");
        let image = LockedExecutable::lock(&executable)?;
        let own_process =
            unsafe { OpenProcess(PROCESS_QUERY_INFORMATION, 0, GetCurrentProcessId()) };
        if own_process.is_null() {
            return Err(io::Error::last_os_error());
        }
        let own_process = unsafe { OwnedHandle::from_raw_handle(own_process) };
        let publisher = image.publisher()?;
        image.verify_running_image(own_process.as_handle())?;
        registration.grant_service_process_identity_access()?;
        let mut listener = AuthorityListener::open(&registration)?;
        report(handle, status(SERVICE_RUNNING, 0))?;

        loop {
            match unsafe { WaitForSingleObject(stop.as_raw_handle(), 0) } {
                WAIT_OBJECT_0 => break,
                WAIT_TIMEOUT => {}
                _ => return Err(io::Error::last_os_error()),
            }
            let request = listener.serve_authority(stop, &main, publisher, &mut registration);
            if registration.needs_registered_listener() {
                // Replace the interactive readiness pipe after the activation exchange. The protected
                // record survives a disconnected caller, and the registered pipe uses its exact SID.
                drop(listener);
                drop(registration);
                registration = AuthorityStartup::open(
                    authority.clone(),
                    agentstoz_screen_community::net::now_ms(),
                )
                .map_err(|_| io::ErrorKind::PermissionDenied)?;
                registration.grant_service_process_identity_access()?;
                listener = AuthorityListener::open(&registration)?;
            }
            if request.is_err() {
                // Invalid, abandoned or unauthenticated connections are scoped to one exchange.
                match unsafe { WaitForSingleObject(stop.as_raw_handle(), 75) } {
                    WAIT_OBJECT_0 => break,
                    WAIT_TIMEOUT => {}
                    _ => return Err(io::Error::last_os_error()),
                }
            }
        }
        report(handle, status(SERVICE_STOP_PENDING, 0))
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn service_status_admits_session_changes_and_stop_only_while_serving() {
            assert_eq!(status(SERVICE_START_PENDING, 0).dwControlsAccepted, 0);
            assert_eq!(
                status(SERVICE_RUNNING, 0).dwControlsAccepted,
                SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN | SERVICE_ACCEPT_SESSIONCHANGE
            );
            assert_eq!(status(SERVICE_STOP_PENDING, 0).dwWaitHint, STOP_HINT_MS);
            assert_eq!(
                status(SERVICE_STOPPED, ERROR_SERVICE_BOOTSTRAP).dwServiceSpecificExitCode,
                ERROR_SERVICE_BOOTSTRAP
            );
            assert!(deployment(None).is_err());
            assert!(deployment(Some(
                r#"{"origin":"http://unsigned","issuerPublicKey":"untrusted","profileId":"unset"}"#
            ))
            .is_err());
        }
    }
}
