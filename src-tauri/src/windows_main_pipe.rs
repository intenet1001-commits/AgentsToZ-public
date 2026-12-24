//! Local transport between signed Main and the exact sidecar process it launched.
//! The greeting proves transport connectivity only. It grants no remote operations.

use crate::computer_use_frame::{reply_checked_with_limit, MAX_REQUEST};
use crate::windows_authority_client;
use crate::windows_workroom_recovery::{WindowsWorkroomRecovery, MAX_WORKROOM_MAIN_REQUEST};
use agentstoz_screen_community::component_proof::authority::ComponentCommand;
use agentstoz_screen_community::win::logon_pipe::logon_security;
use agentstoz_screen_community::win::pipe_io::{complete, event, transfer};
use serde_json::{json, Value};
use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::ptr::{null, null_mut};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{
    GetLastError, ERROR_IO_PENDING, ERROR_PIPE_CONNECTED, HANDLE, INVALID_HANDLE_VALUE,
    WAIT_TIMEOUT,
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED, PIPE_ACCESS_DUPLEX,
};
use windows_sys::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, GetNamedPipeClientProcessId, PIPE_REJECT_REMOTE_CLIENTS,
};
use windows_sys::Win32::System::Threading::{GetProcessId, WaitForSingleObject};
use windows_sys::Win32::System::IO::OVERLAPPED;

const GREETING: &[u8] = b"ATZ-SIDECAR-1";
const RESPONSE: &[u8] = b"ATZ-MAIN-1";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const GREETING_TIMEOUT: Duration = Duration::from_secs(5);
const FRAME_TIMEOUT: Duration = Duration::from_secs(5);
const REPLY_TIMEOUT: Duration = Duration::from_secs(8);

fn check(success: i32) -> io::Result<()> {
    if success == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

fn owned(raw: HANDLE) -> io::Result<OwnedHandle> {
    if raw.is_null() || raw == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    // Only newly allocated handles are passed here.
    Ok(unsafe { OwnedHandle::from_raw_handle(raw) })
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(Some(0)).collect()
}

pub(crate) struct WindowsMainPipe {
    name: String,
    handle: OwnedHandle,
    authority_publisher: Option<[u8; 32]>,
}

impl WindowsMainPipe {
    pub(crate) fn new() -> io::Result<Self> {
        let mut random = [0u8; 32];
        getrandom::fill(&mut random).map_err(|error| io::Error::other(error.to_string()))?;
        let name = format!(
            r"\\.\pipe\AgentsToZ-main-{}",
            random
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>()
        );
        let descriptor = logon_security()?;
        let attributes = descriptor.attributes();
        let handle = owned(unsafe {
            CreateNamedPipeW(
                wide(&name).as_ptr(),
                PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | FILE_FLAG_FIRST_PIPE_INSTANCE,
                PIPE_REJECT_REMOTE_CLIENTS,
                1,
                4096,
                4096,
                0,
                &attributes,
            )
        })?;
        Ok(Self {
            name,
            handle,
            authority_publisher: None,
        })
    }

    pub(crate) fn with_authority(mut self, publisher: [u8; 32]) -> Self {
        // A missing service leaves the app available but cannot enable the authority link.
        if agentstoz_screen_community::tpm::grant_main_process_identity_access().is_ok() {
            self.authority_publisher = Some(publisher);
        }
        self
    }

    pub(crate) fn name(&self) -> &str {
        &self.name
    }

    pub(crate) fn start(self, child: OwnedHandle) -> io::Result<()> {
        let publisher = self.authority_publisher;
        self.start_dispatch(
            child,
            "agentstoz-windows-main-pipe",
            MAX_REQUEST,
            move |value| windows_agent_request(value, publisher),
        )
    }

    pub(crate) fn start_workrooms(
        self,
        child: OwnedHandle,
        app_data: std::path::PathBuf,
        installed_sidecar: Option<std::path::PathBuf>,
    ) -> io::Result<()> {
        let mut recovery = WindowsWorkroomRecovery::new(app_data);
        if let Some(sidecar) = installed_sidecar {
            recovery = recovery.with_launch(sidecar);
        }
        self.start_dispatch(
            child,
            "agentstoz-windows-workroom-pipe",
            MAX_WORKROOM_MAIN_REQUEST,
            move |value| recovery.dispatch(value),
        )
    }

    fn start_dispatch(
        self,
        child: OwnedHandle,
        name: &'static str,
        limit: usize,
        invoke: impl FnMut(Value) -> Value + Send + 'static,
    ) -> io::Result<()> {
        std::thread::Builder::new()
            .name(name.into())
            .spawn(move || {
                if let Err(error) = self.greet(&child) {
                    eprintln!("[{name}] local connection closed: {error}");
                } else if let Err(error) = self.serve(&child, limit, invoke) {
                    if !matches!(
                        error.kind(),
                        io::ErrorKind::BrokenPipe | io::ErrorKind::UnexpectedEof
                    ) {
                        eprintln!("[{name}] framed connection closed: {error}");
                    }
                }
            })?;
        Ok(())
    }

    fn greet(&self, child: &OwnedHandle) -> io::Result<()> {
        let pipe = self.handle.as_raw_handle();
        let event = event()?;
        let mut operation = OVERLAPPED {
            hEvent: event.as_raw_handle(),
            ..Default::default()
        };
        if unsafe { ConnectNamedPipe(pipe, &mut operation) } == 0 {
            match unsafe { GetLastError() } {
                ERROR_PIPE_CONNECTED => {}
                ERROR_IO_PENDING => {
                    unsafe {
                        complete(
                            &self.handle,
                            child,
                            &operation,
                            Some(Instant::now() + CONNECT_TIMEOUT),
                        )
                    }?;
                }
                _ => return Err(io::Error::last_os_error()),
            }
        }
        let mut peer = 0;
        check(unsafe { GetNamedPipeClientProcessId(pipe, &mut peer) })?;
        if peer == 0
            || peer != unsafe { GetProcessId(child.as_raw_handle()) }
            || unsafe { WaitForSingleObject(child.as_raw_handle(), 0) } != WAIT_TIMEOUT
        {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "unexpected pipe client",
            ));
        }
        let deadline = Some(Instant::now() + GREETING_TIMEOUT);
        let mut greeting = [0; GREETING.len()];
        transfer(&self.handle, child, &mut greeting, false, deadline)?;
        if greeting != GREETING {
            return Err(io::ErrorKind::InvalidData.into());
        }
        transfer(&self.handle, child, &mut RESPONSE.to_vec(), true, deadline)
    }

    fn serve(
        &self,
        child: &OwnedHandle,
        limit: usize,
        mut invoke: impl FnMut(Value) -> Value,
    ) -> io::Result<()> {
        loop {
            let mut header = [0; 4];
            transfer(&self.handle, child, &mut header[..1], false, None)?;
            let deadline = Some(Instant::now() + FRAME_TIMEOUT);
            transfer(&self.handle, child, &mut header[1..], false, deadline)?;
            let size = u32::from_be_bytes(header) as usize;
            if !(2..=limit).contains(&size) {
                return Err(io::ErrorKind::InvalidData.into());
            }
            let mut request = vec![0; size];
            transfer(&self.handle, child, &mut request, false, deadline)?;
            let mut bytes = reply_checked_with_limit(&request, limit, &mut invoke)
                .map_err(|_| io::ErrorKind::InvalidData)?;
            let deadline = Some(Instant::now() + REPLY_TIMEOUT);
            transfer(
                &self.handle,
                child,
                &mut (bytes.len() as u32).to_be_bytes(),
                true,
                deadline,
            )?;
            transfer(&self.handle, child, &mut bytes, true, deadline)?;
        }
    }
}

fn windows_agent_request(value: Value, publisher: Option<[u8; 32]>) -> Value {
    if ComponentCommand::parse(&value).is_err() {
        return json!({"success":false,"code":"operation-not-allowed","notDispatched":true});
    }
    let Some(publisher) = publisher else {
        return windows_authority_client::unavailable();
    };
    windows_authority_client::request(publisher, value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::OpenOptions;
    use std::io::{Read, Write};
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsHandle;
    use std::process::{Child, Command, Stdio};

    #[test]
    fn main_routes_only_recognized_component_requests() {
        let unsupported =
            windows_agent_request(json!({"operation":"arbitrary-command"}), Some([0; 32]));
        assert_eq!(unsupported["code"], "operation-not-allowed");
        assert_eq!(unsupported["notDispatched"], true);
        let unavailable =
            windows_agent_request(json!({"operation":"community-component-context"}), None);
        assert_eq!(unavailable, windows_authority_client::unavailable());
    }

    fn spawn_peer(name: &str) -> Child {
        let test = module_path!().split_once("::").unwrap().1.to_owned() + "::child_probe";
        Command::new(std::env::current_exe().unwrap())
            .args(["--ignored", "--exact", &test])
            .env("AGENTSTOZ_TEST_WINDOWS_MAIN_PIPE", name)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap()
    }

    #[test]
    #[ignore = "child process for Windows main pipe tests"]
    fn child_probe() {
        let name = std::env::var("AGENTSTOZ_TEST_WINDOWS_MAIN_PIPE").unwrap();
        if name.is_empty() {
            std::thread::sleep(Duration::from_secs(10));
            return;
        }
        let mut client = OpenOptions::new()
            .read(true)
            .write(true)
            .custom_flags(0x0011_0000)
            .open(name)
            .unwrap();
        client.write_all(GREETING).unwrap();
        let mut response = [0; RESPONSE.len()];
        client.read_exact(&mut response).unwrap();
        assert_eq!(response, RESPONSE);
    }

    #[test]
    fn completes_the_greeting_only_for_the_launched_child() {
        let pipe = WindowsMainPipe::new().unwrap();
        let mut child = spawn_peer(pipe.name());
        let peer = child.as_handle().try_clone_to_owned().unwrap();
        let greeting = pipe.greet(&peer);
        drop(pipe);
        let status = child.wait().unwrap();
        greeting.unwrap();
        assert!(status.success());
    }

    #[test]
    fn shuts_down_if_an_unrelated_child_connects_first() {
        let pipe = WindowsMainPipe::new().unwrap();
        let mut expected = spawn_peer("");
        let peer = expected.as_handle().try_clone_to_owned().unwrap();
        let mut unrelated = spawn_peer(pipe.name());
        let greeting = pipe.greet(&peer);
        drop(pipe);
        let unrelated = unrelated.wait().unwrap();
        let _ = expected.kill();
        let _ = expected.wait();
        assert_eq!(
            greeting.unwrap_err().kind(),
            io::ErrorKind::PermissionDenied
        );
        assert!(!unrelated.success());
    }
}
