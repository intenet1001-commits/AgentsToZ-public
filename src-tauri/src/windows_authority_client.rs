//! Main forwards only component requests to the SCM-owned, signed local authority.
use std::fs::OpenOptions;
use std::io;
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::{AsHandle, AsRawHandle, BorrowedHandle, FromRawHandle, OwnedHandle};
use std::path::Path;
use std::ptr::null;
use std::time::{Duration, Instant};

use agentstoz_screen_community::component_proof::authority::{
    decode_service_response, encode_service_request, MAX_SERVICE_FRAME,
};
use agentstoz_screen_community::tpm::{
    AUTHORITY_CLIENT_ACCESS, AUTHORITY_PIPE, AUTHORITY_REPLY_ACK, COMPONENT_AUTHORITY_SERVICE,
};
use agentstoz_screen_community::value::new_id;
use agentstoz_screen_community::win::image_identity::LockedExecutable;
use serde_json::{json, Value};
use windows_sys::Win32::Foundation::{ERROR_PIPE_BUSY, ERROR_SEM_TIMEOUT, WAIT_TIMEOUT};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_FLAG_OVERLAPPED, SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT, SYNCHRONIZE,
};
use windows_sys::Win32::System::Pipes::{
    GetNamedPipeServerProcessId, GetNamedPipeServerSessionId, WaitNamedPipeW,
};
use windows_sys::Win32::System::Services::{
    CloseServiceHandle, OpenSCManagerW, OpenServiceW, QueryServiceStatusEx, SC_HANDLE,
    SC_MANAGER_CONNECT, SC_STATUS_PROCESS_INFO, SERVICE_QUERY_STATUS, SERVICE_RUNNING,
    SERVICE_STATUS_PROCESS, SERVICE_WIN32_OWN_PROCESS,
};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcessId, OpenProcess, WaitForSingleObject, PROCESS_QUERY_INFORMATION,
    PROCESS_QUERY_LIMITED_INFORMATION,
};

use agentstoz_screen_community::win::pipe_io::transfer;

const SERVICE_EXE: &str = "agentstoz-community-authority.exe";
const EXCHANGE_TIMEOUT: Duration = Duration::from_secs(4);
const PIPE_WAIT_BUDGET: Duration = Duration::from_secs(1);

struct ServiceHandle(SC_HANDLE);

impl Drop for ServiceHandle {
    fn drop(&mut self) {
        unsafe { CloseServiceHandle(self.0) };
    }
}

impl ServiceHandle {
    fn open() -> io::Result<Self> {
        let manager = unsafe { OpenSCManagerW(null(), null(), SC_MANAGER_CONNECT) };
        if manager.is_null() {
            return Err(io::Error::last_os_error());
        }
        let manager = Self(manager);
        let name: Vec<u16> = COMPONENT_AUTHORITY_SERVICE
            .encode_utf16()
            .chain(Some(0))
            .collect();
        let service = unsafe { OpenServiceW(manager.0, name.as_ptr(), SERVICE_QUERY_STATUS) };
        if service.is_null() {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(service))
    }

    fn running_pid(&self) -> io::Result<u32> {
        let mut status = SERVICE_STATUS_PROCESS::default();
        let mut bytes_needed = 0;
        let ok = unsafe {
            QueryServiceStatusEx(
                self.0,
                SC_STATUS_PROCESS_INFO,
                std::ptr::addr_of_mut!(status).cast(),
                std::mem::size_of_val(&status) as u32,
                &mut bytes_needed,
            )
        };
        if ok != 0
            && status.dwCurrentState == SERVICE_RUNNING
            && status.dwServiceType == SERVICE_WIN32_OWN_PROCESS
            && status.dwProcessId != 0
        {
            Ok(status.dwProcessId)
        } else {
            Err(io::ErrorKind::NotConnected.into())
        }
    }
}

fn check_server(pipe: BorrowedHandle<'_>, expected_pid: u32) -> io::Result<()> {
    let mut id = 0;
    let mut session = u32::MAX;
    let pipe = pipe.as_raw_handle();
    if unsafe { GetNamedPipeServerProcessId(pipe, &mut id) } == 0
        || id != expected_pid
        || unsafe { GetNamedPipeServerSessionId(pipe, &mut session) } == 0
        || session != 0
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

struct Connection {
    pipe: OwnedHandle,
    process: OwnedHandle,
    service: ServiceHandle,
    pid: u32,
    _image: LockedExecutable,
}

fn open_authority_pipe(path: &str, deadline: Instant) -> io::Result<(OwnedHandle, Instant)> {
    let name: Vec<u16> = path.encode_utf16().chain(Some(0)).collect();
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(io::Error::from_raw_os_error(ERROR_SEM_TIMEOUT as i32));
        }
        // The authenticated server can verify the caller SID and session. It cannot act as the caller.
        match OpenOptions::new()
            .access_mode(AUTHORITY_CLIENT_ACCESS)
            .custom_flags(FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION)
            .open(path)
        {
            Ok(pipe) => return Ok((pipe.into(), Instant::now())),
            Err(error) if error.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) => {
                // The authority has one instance. Wait only before sending any request bytes.
                let wait_ms = remaining.as_millis().clamp(1, u128::from(u32::MAX - 1)) as u32;
                if unsafe { WaitNamedPipeW(name.as_ptr(), wait_ms) } == 0 {
                    return Err(io::Error::last_os_error());
                }
            }
            Err(error) => return Err(error),
        }
    }
}

impl Connection {
    fn open(path: &Path, publisher: [u8; 32]) -> io::Result<(Self, Instant)> {
        let service = ServiceHandle::open()?;
        let pid = service.running_pid()?;
        let process =
            unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, 0, pid) };
        if process.is_null() {
            return Err(io::Error::last_os_error());
        }
        let process = unsafe { OwnedHandle::from_raw_handle(process) };
        let image = LockedExecutable::lock(path)?;
        // SCM and the pipe authenticate the service PID. The service checks its exact mapped
        // image and holds its own file lock throughout its lifetime, before advertising RUNNING.
        image.verify_running_path(process.as_handle())?;
        if image.publisher()? != publisher {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "Windows authority has a different Authenticode publisher",
            ));
        }
        let (pipe, connected_at) =
            open_authority_pipe(AUTHORITY_PIPE, Instant::now() + PIPE_WAIT_BUDGET)?;
        check_server(pipe.as_handle(), pid)?;
        let connection = Self {
            pipe,
            process,
            service,
            pid,
            _image: image,
        };
        connection.check_live()?;
        Ok((connection, connected_at))
    }

    fn check_live(&self) -> io::Result<()> {
        if unsafe { WaitForSingleObject(self.process.as_raw_handle(), 0) } != WAIT_TIMEOUT
            || self.service.running_pid()? != self.pid
        {
            return Err(io::ErrorKind::NotConnected.into());
        }
        check_server(self.pipe.as_handle(), self.pid)
    }

    fn exchange(&self, id: &str, mut bytes: Vec<u8>, deadline: Instant) -> io::Result<Value> {
        let deadline = Some(deadline);
        transfer(
            &self.pipe,
            &self.process,
            &mut (bytes.len() as u32).to_be_bytes(),
            true,
            deadline,
        )?;
        transfer(&self.pipe, &self.process, &mut bytes, true, deadline)?;
        let mut header = [0; 4];
        transfer(&self.pipe, &self.process, &mut header, false, deadline)?;
        let size = u32::from_be_bytes(header) as usize;
        if !(2..=MAX_SERVICE_FRAME).contains(&size) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let mut body = vec![0; size];
        transfer(&self.pipe, &self.process, &mut body, false, deadline)?;
        self.check_live()?;
        let response = decode_service_response(id, &body).ok_or(io::ErrorKind::InvalidData)?;
        // The server may disconnect once it knows this reply has been read.
        let _ = transfer(
            &self.pipe,
            &self.process,
            &mut [AUTHORITY_REPLY_ACK],
            true,
            deadline,
        );
        Ok(response)
    }
}

pub(crate) fn unavailable() -> Value {
    json!({"success":false,"code":"windows-community-authority-unavailable","notDispatched":true})
}

pub(crate) fn request(publisher: [u8; 32], request: Value) -> Value {
    exchange_request(publisher, request, EXCHANGE_TIMEOUT)
}

// Called from the native registration window after Windows Hello. The sidecar operation allowlist
// does not accept this request.
pub(crate) fn prepare_local_ops_enrollment(
    profile_id: &str,
    device_id: &str,
    agent_device_id: &str,
) -> io::Result<Value> {
    local_ops_exchange(
        json!({
            "operation":"windows-ops-prepare",
            "profileId":profile_id,
            "deviceId":device_id,
            "agentDeviceId":agent_device_id
        }),
        Duration::from_secs(23),
    )
}

pub(crate) fn local_ops_context() -> io::Result<Value> {
    local_ops_exchange(
        json!({"operation":"community-component-context"}),
        EXCHANGE_TIMEOUT,
    )
}

pub(crate) fn install_local_ops_grant(plan: Value, grant: Value) -> io::Result<Value> {
    local_ops_exchange(
        json!({
            "operation":"windows-ops-activate", "plan":plan, "grant":grant
        }),
        Duration::from_secs(23),
    )
}

fn local_ops_exchange(request: Value, timeout: Duration) -> io::Result<Value> {
    let image = LockedExecutable::lock(&std::env::current_exe()?)?;
    let process = unsafe { OpenProcess(PROCESS_QUERY_INFORMATION, 0, GetCurrentProcessId()) };
    if process.is_null() {
        return Err(io::Error::last_os_error());
    }
    let process = unsafe { OwnedHandle::from_raw_handle(process) };
    image.verify_running_image(process.as_handle())?;
    let publisher = image.publisher()?;
    agentstoz_screen_community::tpm::grant_main_process_identity_access()?;
    Ok(exchange_request(publisher, request, timeout))
}

fn exchange_request(publisher: [u8; 32], request: Value, timeout: Duration) -> Value {
    let id = new_id();
    let Some(bytes) = encode_service_request(&id, request) else {
        return json!({"success":false,"code":"operation-not-allowed","notDispatched":true});
    };
    let Ok(path) = std::env::current_exe() else {
        return unavailable();
    };
    let Some(directory) = path.parent() else {
        return unavailable();
    };
    let (connection, connected_at) =
        match Connection::open(&directory.join("resources").join(SERVICE_EXE), publisher) {
            Ok(connection) => connection,
            Err(error) if error.raw_os_error() == Some(ERROR_SEM_TIMEOUT as i32) => {
                return json!({"success":false,"code":"windows-community-authority-busy","notDispatched":true});
            }
            Err(_) => return unavailable(),
        };
    // The service starts its response budget on connection, separately from a busy pipe wait.
    let deadline = connected_at + timeout;
    if Instant::now() >= deadline {
        return unavailable();
    }
    connection.exchange(&id, bytes, deadline).unwrap_or_else(|_| {
        json!({"success":false,"code":"windows-community-authority-outcome-unknown","notDispatched":false})
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ptr::null_mut;
    use windows_sys::Win32::Foundation::{
        GetLastError, ERROR_PIPE_CONNECTED, INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::Storage::FileSystem::PIPE_ACCESS_DUPLEX;
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, PIPE_REJECT_REMOTE_CLIENTS,
    };

    #[test]
    fn authority_client_waits_for_a_busy_pipe_before_any_request_is_sent() {
        let path = format!(r"\\.\pipe\AgentsToZAuthorityWaitTest-{}", new_id());
        let wide: Vec<u16> = path.encode_utf16().chain(Some(0)).collect();
        let raw = unsafe {
            CreateNamedPipeW(
                wide.as_ptr(),
                PIPE_ACCESS_DUPLEX,
                PIPE_REJECT_REMOTE_CLIENTS,
                1,
                1024,
                1024,
                0,
                null(),
            )
        };
        assert_ne!(raw, INVALID_HANDLE_VALUE);
        let server = unsafe { OwnedHandle::from_raw_handle(raw) };
        let (occupied, _) =
            open_authority_pipe(&path, Instant::now() + Duration::from_secs(2)).unwrap();
        let busy = OpenOptions::new().read(true).write(true).open(&path).unwrap_err();
        assert_eq!(busy.raw_os_error(), Some(ERROR_PIPE_BUSY as i32));
        let timed_out =
            open_authority_pipe(&path, Instant::now() + Duration::from_millis(25)).unwrap_err();
        assert_eq!(timed_out.raw_os_error(), Some(ERROR_SEM_TIMEOUT as i32));
        let reconnect = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            drop(occupied);
            let released_at = Instant::now();
            assert_ne!(unsafe { DisconnectNamedPipe(server.as_raw_handle()) }, 0);
            if unsafe { ConnectNamedPipe(server.as_raw_handle(), null_mut()) } == 0 {
                assert_eq!(unsafe { GetLastError() }, ERROR_PIPE_CONNECTED);
            }
            released_at
        });
        let (connected, connected_at) =
            open_authority_pipe(&path, Instant::now() + Duration::from_secs(2)).unwrap();
        assert!(connected_at >= reconnect.join().unwrap());
        drop(connected);
    }

    #[test]
    fn authority_client_rejects_a_pipe_from_a_different_process() {
        let path = format!(r"\\.\pipe\AgentsToZAuthorityClientTest-{}", new_id());
        let wide: Vec<u16> = path.encode_utf16().chain(Some(0)).collect();
        let raw = unsafe {
            CreateNamedPipeW(
                wide.as_ptr(),
                PIPE_ACCESS_DUPLEX,
                PIPE_REJECT_REMOTE_CLIENTS,
                1,
                1024,
                1024,
                0,
                null(),
            )
        };
        assert_ne!(raw, INVALID_HANDLE_VALUE);
        let server = unsafe { OwnedHandle::from_raw_handle(raw) };
        let client = OpenOptions::new()
            .read(true)
            .write(true)
            .open(path)
            .unwrap();
        if unsafe { ConnectNamedPipe(server.as_raw_handle(), null_mut()) } == 0 {
            assert_eq!(unsafe { GetLastError() }, ERROR_PIPE_CONNECTED);
        }
        let wrong_process = std::process::id().wrapping_add(1);
        assert_eq!(
            check_server(client.as_handle(), wrong_process)
                .unwrap_err()
                .kind(),
            io::ErrorKind::PermissionDenied
        );
    }
}
