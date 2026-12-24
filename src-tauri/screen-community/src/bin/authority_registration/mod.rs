//! Installer-only SCM administration for the signed machine-wide authority service.
use std::ffi::{OsStr, OsString};
use std::io;
use std::os::windows::ffi::OsStringExt;
use std::os::windows::io::{AsHandle, FromRawHandle, OwnedHandle};
use std::path::PathBuf;
use std::ptr::{null, null_mut};
use std::time::{Duration, Instant};

use agentstoz_screen_community::tpm::{prepare_authority_directory, COMPONENT_AUTHORITY_SERVICE};
use agentstoz_screen_community::win::image_identity::LockedExecutable;
use base64::{engine::general_purpose::STANDARD, Engine};
use windows_sys::Win32::Foundation::{
    ERROR_INSUFFICIENT_BUFFER, ERROR_SERVICE_ALREADY_RUNNING, ERROR_SERVICE_DOES_NOT_EXIST,
    ERROR_SERVICE_NOT_ACTIVE,
};
use windows_sys::Win32::Storage::FileSystem::DELETE;
use windows_sys::Win32::System::Com::CoTaskMemFree;
use windows_sys::Win32::System::Services::*;
use windows_sys::Win32::System::Threading::{
    GetCurrentProcessId, OpenProcess, PROCESS_QUERY_INFORMATION,
};
use windows_sys::Win32::UI::Shell::{FOLDERID_ProgramFiles, SHGetKnownFolderPath};

const SERVICE_EXE: &str = "agentstoz-community-authority.exe";
const TRANSITION_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone, Copy)]
enum Action {
    Install,
    Pause,
    Uninstall,
}

impl Action {
    fn parse(args: &[OsString]) -> Option<Self> {
        let [command] = args else { return None };
        match command.to_str()? {
            "--install-registration" => Some(Self::Install),
            "--pause-registration" => Some(Self::Pause),
            "--uninstall-registration" => Some(Self::Uninstall),
            _ => None,
        }
    }
}

fn refused(reason: &str) -> io::Error {
    io::Error::new(io::ErrorKind::PermissionDenied, reason)
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(Some(0)).collect()
}

fn program_files() -> io::Result<PathBuf> {
    let mut path = null_mut();
    let result = unsafe { SHGetKnownFolderPath(&FOLDERID_ProgramFiles, 0, null_mut(), &mut path) };
    if path.is_null() {
        return Err(refused("cannot resolve machine installation root"));
    }
    let folder = if result == 0 {
        let pointer = windows::core::PCWSTR(path);
        Ok(PathBuf::from(OsString::from_wide(unsafe {
            pointer.as_wide()
        })))
    } else {
        Err(refused("cannot resolve machine installation root"))
    };
    unsafe { CoTaskMemFree(path.cast()) };
    folder
}

fn name_is(actual: Option<&OsStr>, expected: &str) -> bool {
    actual
        .and_then(OsStr::to_str)
        .is_some_and(|name| name.eq_ignore_ascii_case(expected))
}

fn validate_installed_binary() -> io::Result<String> {
    let publisher: [u8; 32] = option_env!("AGENTSTOZ_WINDOWS_AUTHORITY_INSTALLER_PIN")
        .and_then(|pin| STANDARD.decode(pin).ok())
        .and_then(|bytes| bytes.try_into().ok())
        .ok_or_else(|| refused("service registration is disabled in this build"))?;
    let executable = std::env::current_exe()?;
    let resources = executable
        .parent()
        .ok_or_else(|| refused("invalid service executable path"))?;
    let install = resources
        .parent()
        .ok_or_else(|| refused("invalid service executable path"))?;
    let root = program_files()?;
    if !name_is(executable.file_name(), SERVICE_EXE)
        || !name_is(resources.file_name(), "resources")
        || !install.starts_with(&root)
        || install == root
    {
        return Err(refused(
            "service registration requires the machine installation directory",
        ));
    }

    let process = unsafe { OpenProcess(PROCESS_QUERY_INFORMATION, 0, GetCurrentProcessId()) };
    if process.is_null() {
        return Err(io::Error::last_os_error());
    }
    let process = unsafe { OwnedHandle::from_raw_handle(process) };
    LockedExecutable::lock(&executable)?
        .verify_running_publisher(process.as_handle(), publisher)?;
    if LockedExecutable::lock(&install.join("app.exe"))?.publisher()? != publisher {
        return Err(refused("installed app publisher does not match"));
    }
    Ok(format!(
        "\"{}\"",
        executable
            .to_str()
            .ok_or_else(|| refused("invalid Windows executable path"))?
    ))
}

struct ScHandle(SC_HANDLE);

impl Drop for ScHandle {
    fn drop(&mut self) {
        unsafe { CloseServiceHandle(self.0) };
    }
}

impl ScHandle {
    fn new(handle: SC_HANDLE) -> io::Result<Self> {
        if handle.is_null() {
            Err(io::Error::last_os_error())
        } else {
            Ok(Self(handle))
        }
    }

    fn existing(manager: &Self, action: Action) -> io::Result<Option<Self>> {
        let operation = match action {
            Action::Install => SERVICE_START | SERVICE_CHANGE_CONFIG,
            Action::Pause => SERVICE_STOP,
            Action::Uninstall => SERVICE_STOP | DELETE,
        };
        let access = SERVICE_QUERY_CONFIG | SERVICE_QUERY_STATUS | operation;
        let handle = unsafe {
            OpenServiceW(
                manager.0,
                wide(COMPONENT_AUTHORITY_SERVICE).as_ptr(),
                access,
            )
        };
        match Self::new(handle) {
            Ok(handle) => Ok(Some(handle)),
            Err(error) if error.raw_os_error() == Some(ERROR_SERVICE_DOES_NOT_EXIST as i32) => {
                Ok(None)
            }
            Err(error) => Err(error),
        }
    }

    fn verify_registration(&self, binary: &str, account: &str) -> io::Result<StartupMode> {
        let mut bytes = 0;
        unsafe { QueryServiceConfigW(self.0, null_mut(), 0, &mut bytes) };
        if unsafe { windows_sys::Win32::Foundation::GetLastError() } != ERROR_INSUFFICIENT_BUFFER
            || !(std::mem::size_of::<QUERY_SERVICE_CONFIGW>() as u32..=65_536).contains(&bytes)
        {
            return Err(refused("cannot inspect service registration"));
        }
        let words = (bytes as usize).div_ceil(std::mem::size_of::<usize>());
        let mut buffer = vec![0usize; words];
        let config = buffer.as_mut_ptr().cast::<QUERY_SERVICE_CONFIGW>();
        if unsafe { QueryServiceConfigW(self.0, config, bytes, &mut bytes) } == 0 {
            return Err(io::Error::last_os_error());
        }
        // The returned strings are owned by the successful query's buffer.
        let config = unsafe { &*config };
        let path = unsafe { windows::core::PCWSTR(config.lpBinaryPathName).to_string() }.ok();
        let user = unsafe { windows::core::PCWSTR(config.lpServiceStartName).to_string() }.ok();
        registration_mode(
            config.dwServiceType,
            config.dwStartType,
            path.as_deref(),
            user.as_deref(),
            binary,
            account,
        )
        .ok_or_else(|| {
            refused(
                "service registration belongs to a different executable, account or startup mode",
            )
        })
    }

    fn start_after_provisioning(&self, binary: &str, account: &str) -> io::Result<()> {
        let mode = self.verify_registration(binary, account)?;
        prepare_authority_directory()?;
        self.start()?;
        if mode == StartupMode::Demand {
            // Commit automatic boot startup only after the exact service has reached Running.
            if unsafe {
                ChangeServiceConfigW(
                    self.0,
                    SERVICE_NO_CHANGE,
                    SERVICE_AUTO_START,
                    SERVICE_NO_CHANGE,
                    null(),
                    null(),
                    null_mut(),
                    null(),
                    null(),
                    null(),
                    null(),
                )
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            if self.verify_registration(binary, account)? != StartupMode::Automatic {
                return Err(refused("service boot startup did not persist"));
            }
        }
        Ok(())
    }

    fn running_state(&self) -> io::Result<u32> {
        let mut status = SERVICE_STATUS_PROCESS::default();
        let mut bytes = 0;
        let ok = unsafe {
            QueryServiceStatusEx(
                self.0,
                SC_STATUS_PROCESS_INFO,
                std::ptr::addr_of_mut!(status).cast(),
                std::mem::size_of_val(&status) as u32,
                &mut bytes,
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(status.dwCurrentState)
    }

    fn start(&self) -> io::Result<()> {
        match self.running_state()? {
            SERVICE_RUNNING => return Ok(()),
            SERVICE_START_PENDING => {}
            SERVICE_STOPPED => {
                if unsafe { StartServiceW(self.0, 0, null()) } == 0 {
                    let error = io::Error::last_os_error();
                    if error.raw_os_error() != Some(ERROR_SERVICE_ALREADY_RUNNING as i32) {
                        return Err(error);
                    }
                }
            }
            _ => return Err(refused("service is not available to start")),
        }
        let deadline = Instant::now() + TRANSITION_TIMEOUT;
        while Instant::now() < deadline {
            match self.running_state()? {
                SERVICE_RUNNING => return Ok(()),
                SERVICE_START_PENDING => std::thread::sleep(Duration::from_millis(100)),
                _ => return Err(refused("service did not reach running state")),
            }
        }
        Err(io::ErrorKind::TimedOut.into())
    }

    fn stop(&self) -> io::Result<()> {
        match self.running_state()? {
            SERVICE_STOPPED => return Ok(()),
            SERVICE_STOP_PENDING => {}
            _ => {
                let mut status = SERVICE_STATUS::default();
                if unsafe { ControlService(self.0, SERVICE_CONTROL_STOP, &mut status) } == 0 {
                    let error = io::Error::last_os_error();
                    if error.raw_os_error() != Some(ERROR_SERVICE_NOT_ACTIVE as i32) {
                        return Err(error);
                    }
                }
            }
        }
        let deadline = Instant::now() + TRANSITION_TIMEOUT;
        while Instant::now() < deadline {
            if self.running_state()? == SERVICE_STOPPED {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        Err(io::ErrorKind::TimedOut.into())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum StartupMode {
    Demand,
    Automatic,
}

fn registration_mode(
    kind: u32,
    startup: u32,
    actual_path: Option<&str>,
    actual_account: Option<&str>,
    binary: &str,
    account: &str,
) -> Option<StartupMode> {
    if kind != SERVICE_WIN32_OWN_PROCESS
        || !actual_path.is_some_and(|path| path.eq_ignore_ascii_case(binary))
        || !actual_account.is_some_and(|name| name.eq_ignore_ascii_case(account))
    {
        return None;
    }
    match startup {
        SERVICE_DEMAND_START => Some(StartupMode::Demand),
        SERVICE_AUTO_START => Some(StartupMode::Automatic),
        _ => None,
    }
}

pub(super) fn run(args: &[OsString]) -> io::Result<()> {
    let action = Action::parse(args).ok_or(io::ErrorKind::InvalidInput)?;
    let binary = validate_installed_binary()?;
    let account = format!(r"NT SERVICE\{COMPONENT_AUTHORITY_SERVICE}");
    let access = SC_MANAGER_CONNECT
        | if matches!(action, Action::Install) {
            SC_MANAGER_CREATE_SERVICE
        } else {
            0
        };
    let manager = ScHandle::new(unsafe { OpenSCManagerW(null(), null(), access) })?;
    if let Some(service) = ScHandle::existing(&manager, action)? {
        match action {
            Action::Install => service.start_after_provisioning(&binary, &account)?,
            Action::Pause | Action::Uninstall => {
                service.verify_registration(&binary, &account)?;
                service.stop()?;
                if matches!(action, Action::Uninstall) && unsafe { DeleteService(service.0) } == 0 {
                    return Err(io::Error::last_os_error());
                }
            }
        }
    } else if matches!(action, Action::Install) {
        let owned = ScHandle::new(unsafe {
            CreateServiceW(
                manager.0,
                wide(COMPONENT_AUTHORITY_SERVICE).as_ptr(),
                wide("AgentsToZ Community Authority").as_ptr(),
                DELETE
                    | SERVICE_QUERY_CONFIG
                    | SERVICE_QUERY_STATUS
                    | SERVICE_START
                    | SERVICE_STOP
                    | SERVICE_CHANGE_CONFIG,
                SERVICE_WIN32_OWN_PROCESS,
                SERVICE_DEMAND_START,
                SERVICE_ERROR_NORMAL,
                wide(&binary).as_ptr(),
                null(),
                null_mut(),
                null(),
                wide(&account).as_ptr(),
                null(),
            )
        })?;
        if let Err(error) = owned.start_after_provisioning(&binary, &account) {
            // Roll back only a registration made by this invocation. The store is preserved.
            let rollback = owned.stop().and_then(|()| {
                if unsafe { DeleteService(owned.0) } == 0 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
            if let Err(rollback) = rollback {
                return Err(io::Error::other(format!(
                    "authority startup failed ({error}); unable to remove the new service ({rollback})"
                )));
            }
            return Err(error);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installer_accepts_demand_and_automatic_start_only_for_the_exact_service() {
        let account = r"NT SERVICE\AgentsToZCommunityAuthority";
        let binary =
            r#""C:\Program Files\AgentsToZ_byCS\resources\agentstoz-community-authority.exe""#;
        for (startup, expected) in [
            (SERVICE_DEMAND_START, Some(StartupMode::Demand)),
            (SERVICE_AUTO_START, Some(StartupMode::Automatic)),
            (SERVICE_DISABLED, None),
            (SERVICE_BOOT_START, None),
        ] {
            assert_eq!(
                registration_mode(
                    SERVICE_WIN32_OWN_PROCESS,
                    startup,
                    Some(binary),
                    Some(account),
                    binary,
                    account
                ),
                expected
            );
        }
        assert_eq!(
            registration_mode(
                SERVICE_WIN32_SHARE_PROCESS,
                SERVICE_AUTO_START,
                Some(binary),
                Some(account),
                binary,
                account
            ),
            None
        );
        assert_eq!(
            registration_mode(
                SERVICE_WIN32_OWN_PROCESS,
                SERVICE_AUTO_START,
                Some(binary),
                Some("LocalSystem"),
                binary,
                account
            ),
            None
        );
        assert_eq!(
            registration_mode(
                SERVICE_WIN32_OWN_PROCESS,
                SERVICE_DEMAND_START,
                Some(&format!("{binary} --debug")),
                Some(account),
                binary,
                account
            ),
            None
        );
        assert!(
            Action::parse(&["--install-registration".into(), "caller binary".into()]).is_none()
        );
    }
}
