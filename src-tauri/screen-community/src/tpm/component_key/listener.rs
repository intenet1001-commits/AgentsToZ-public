//! Local server transport for the Windows component authority service.
use std::io;
use std::os::windows::io::{AsHandle, AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::Path;
use std::ptr::null_mut;
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{
    GetLastError, ERROR_IO_PENDING, ERROR_PIPE_CONNECTED, INVALID_HANDLE_VALUE, WAIT_TIMEOUT,
};
use windows_sys::Win32::Security::Authorization::ConvertStringSidToSidW;
use windows_sys::Win32::Security::{EqualSid, IsValidSid, SECURITY_ATTRIBUTES};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED, FILE_READ_ATTRIBUTES, FILE_READ_DATA,
    FILE_WRITE_DATA, PIPE_ACCESS_DUPLEX, SYNCHRONIZE,
};
use windows_sys::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, PIPE_REJECT_REMOTE_CLIENTS,
};
use windows_sys::Win32::System::IO::OVERLAPPED;

use windows_sys::Win32::System::Threading::WaitForSingleObject;

use crate::component_proof::authority::MAX_SERVICE_FRAME;
use crate::win::pipe_io::{complete, event, transfer};

use super::{
    sid_text, wide, AuthorityStartup, KeyDescriptor, LocalMemory, ServiceSid,
    VerifiedAuthorityPeer, INTERACTIVE_SID,
};

pub const AUTHORITY_PIPE: &str = r"\\.\pipe\AgentsToZCommunityAuthority-v1";
pub const AUTHORITY_REPLY_ACK: u8 = 0x06;
// FILE_APPEND_DATA has the same bit as FILE_CREATE_PIPE_INSTANCE. The client receives no such right.
pub const AUTHORITY_CLIENT_ACCESS: u32 =
    FILE_READ_DATA | FILE_WRITE_DATA | FILE_READ_ATTRIBUTES | SYNCHRONIZE;
const REQUEST_DEADLINE: Duration = Duration::from_secs(4);
const ENROLLMENT_DEADLINE: Duration = Duration::from_secs(22);

fn refuse() -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        "Windows authority peer refused",
    )
}

pub struct AuthorityListener {
    pipe: OwnedHandle,
    approved_user: Option<LocalMemory>,
}

impl AuthorityListener {
    /// The pending endpoint is reachable by interactive users for read-only enrollment status.
    /// A registered endpoint is restricted to the exact account in the protected record.
    pub fn open(authority: &AuthorityStartup) -> io::Result<Self> {
        Self::open_for_user(authority.approved_user_sid())
    }

    fn open_for_user(approved_user: Option<&str>) -> io::Result<Self> {
        let service = ServiceSid::for_current_service().map_err(|_| refuse())?;
        let approved_user = approved_user.map(Self::parse_sid).transpose()?;
        if approved_user
            .as_ref()
            .is_some_and(|user| unsafe { EqualSid(service.pointer(), user.0) } != 0)
        {
            return Err(refuse());
        }
        Self::open_at(
            AUTHORITY_PIPE,
            &sid_text(service.pointer()).map_err(|_| refuse())?,
            approved_user,
        )
    }

    fn parse_sid(value: &str) -> io::Result<LocalMemory> {
        let mut sid = null_mut();
        let parsed = unsafe { ConvertStringSidToSidW(wide(value).as_ptr(), &mut sid) };
        if parsed == 0 {
            return Err(io::Error::last_os_error());
        }
        let sid = LocalMemory(sid);
        if unsafe { IsValidSid(sid.0) } == 0 {
            return Err(refuse());
        }
        Ok(sid)
    }

    fn open_at(name: &str, owner: &str, approved_user: Option<LocalMemory>) -> io::Result<Self> {
        let client = match &approved_user {
            Some(user) => sid_text(user.0).map_err(|_| refuse())?,
            None => INTERACTIVE_SID.to_owned(),
        };
        let dacl = KeyDescriptor::parse(&format!(
            "O:{owner}D:P(A;;GA;;;{owner})(A;;0x{AUTHORITY_CLIENT_ACCESS:08x};;;{client})"
        ))
        .map_err(|_| refuse())?;
        let attributes = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: dacl.memory.0,
            bInheritHandle: 0,
        };
        let pipe = unsafe {
            CreateNamedPipeW(
                wide(name).as_ptr(),
                PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | FILE_FLAG_FIRST_PIPE_INSTANCE,
                PIPE_REJECT_REMOTE_CLIENTS,
                1,
                4096,
                4096,
                0,
                &attributes,
            )
        };
        if pipe == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        Ok(Self {
            pipe: unsafe { OwnedHandle::from_raw_handle(pipe) },
            approved_user,
        })
    }

    /// Runs a request after authenticating the signed Main and the originating Windows session.
    pub fn serve_authority(
        &self,
        stop: &OwnedHandle,
        main_path: &Path,
        main_publisher: [u8; 32],
        authority: &mut AuthorityStartup,
    ) -> io::Result<()> {
        self.serve(stop, main_path, main_publisher, |peer, body| {
            authority.dispatch(peer, body)
        })
    }

    fn serve(
        &self,
        stop: &OwnedHandle,
        main_path: &Path,
        main_publisher: [u8; 32],
        reply: impl FnOnce(&VerifiedAuthorityPeer<'_>, &[u8]) -> Option<Vec<u8>>,
    ) -> io::Result<()> {
        self.connect(stop)?;
        let _disconnect = Disconnect(&self.pipe);
        self.check_stop(stop)?;
        let budget = if self.approved_user.is_none() {
            ENROLLMENT_DEADLINE
        } else {
            REQUEST_DEADLINE
        };
        let deadline = Some(Instant::now() + budget);
        let peer =
            VerifiedAuthorityPeer::authenticate(self.pipe.as_handle(), main_path, main_publisher)
                .map_err(|_| refuse())?;
        self.exchange(&peer, deadline, reply)
    }

    fn check_stop(&self, stop: &OwnedHandle) -> io::Result<()> {
        if unsafe { WaitForSingleObject(stop.as_raw_handle(), 0) } != WAIT_TIMEOUT {
            return Err(io::ErrorKind::Interrupted.into());
        }
        Ok(())
    }

    fn connect(&self, stop: &OwnedHandle) -> io::Result<()> {
        self.check_stop(stop)?;
        let event = event()?;
        let mut operation = OVERLAPPED {
            hEvent: event.as_raw_handle(),
            ..Default::default()
        };
        if unsafe { ConnectNamedPipe(self.pipe.as_raw_handle(), &mut operation) } == 0 {
            match unsafe { GetLastError() } {
                ERROR_PIPE_CONNECTED => {}
                ERROR_IO_PENDING => {
                    unsafe { complete(&self.pipe, stop, &operation, None) }?;
                }
                _ => return Err(io::Error::last_os_error()),
            }
        }
        Ok(())
    }

    fn exchange(
        &self,
        peer: &VerifiedAuthorityPeer<'_>,
        deadline: Option<Instant>,
        reply: impl FnOnce(&VerifiedAuthorityPeer<'_>, &[u8]) -> Option<Vec<u8>>,
    ) -> io::Result<()> {
        let process = peer.process();
        let mut header = [0; 4];
        transfer(&self.pipe, process, &mut header, false, deadline)?;
        let bytes = u32::from_be_bytes(header) as usize;
        if !(2..=MAX_SERVICE_FRAME).contains(&bytes) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let mut body = vec![0; bytes];
        transfer(&self.pipe, process, &mut body, false, deadline)?;
        peer.require_pipe_account(self.approved_user.as_ref().map(|user| user.0))
            .map_err(|_| refuse())?;
        let mut response = reply(peer, &body).ok_or(io::ErrorKind::InvalidData)?;
        transfer(
            &self.pipe,
            process,
            &mut (response.len() as u32).to_be_bytes(),
            true,
            deadline,
        )?;
        transfer(&self.pipe, process, &mut response, true, deadline)?;
        // DisconnectNamedPipe can discard unread bytes. Use a bounded acknowledgement,
        // rather than blocking indefinitely in FlushFileBuffers for a client that stops reading.
        let mut ack = [0];
        transfer(&self.pipe, process, &mut ack, false, deadline)?;
        if ack != [AUTHORITY_REPLY_ACK] {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(())
    }
}

struct Disconnect<'a>(&'a OwnedHandle);

impl Drop for Disconnect<'_> {
    fn drop(&mut self) {
        unsafe { DisconnectNamedPipe(self.0.as_raw_handle()) };
    }
}

#[cfg(test)]
mod tests {
    use super::super::{store::authority_test_store, ProcessToken};
    use super::*;
    use crate::component_proof::authority::encode_service_request;
    use crate::value::{b64, new_id};
    use crate::win::image_identity::LockedExecutable;
    use std::process::{Child, Command, Stdio};
    use windows_sys::Win32::Security::{GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER};
    use windows_sys::Win32::Storage::FileSystem::FILE_APPEND_DATA;
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken, SetEvent};

    fn test_account() -> String {
        let mut token = null_mut();
        assert_ne!(
            unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) },
            0
        );
        let token = ProcessToken(token);
        let mut user = [0usize; 32];
        let mut used = 0;
        assert_ne!(
            unsafe {
                GetTokenInformation(
                    token.0,
                    TokenUser,
                    user.as_mut_ptr().cast(),
                    std::mem::size_of_val(&user) as u32,
                    &mut used,
                )
            },
            0
        );
        sid_text(unsafe { (*user.as_ptr().cast::<TOKEN_USER>()).User.Sid }).unwrap()
    }

    fn test_listener() -> (String, AuthorityListener) {
        let name = format!("AgentsToZ-AuthorityListenerTest-{}", new_id());
        let account = test_account();
        let pipe = AuthorityListener::open_at(
            &format!(r"\\.\pipe\{name}"),
            &account,
            Some(AuthorityListener::parse_sid(&account).unwrap()),
        )
        .unwrap();
        (name, pipe)
    }

    #[test]
    fn authority_listener_requires_service_and_reserves_only_one_pipe_instance() {
        let account = test_account();
        assert_eq!(
            AuthorityListener::open_for_user(Some(&account))
                .err()
                .unwrap()
                .kind(),
            io::ErrorKind::PermissionDenied
        );
        assert_eq!(AUTHORITY_CLIENT_ACCESS & FILE_APPEND_DATA, 0);
        let (name, listener) = test_listener();
        let colliding = AuthorityListener::open_at(
            &format!(r"\\.\pipe\{name}"),
            &account,
            Some(AuthorityListener::parse_sid(&account).unwrap()),
        );
        assert!(colliding.is_err());
        let stop = event().unwrap();
        assert_ne!(unsafe { SetEvent(stop.as_raw_handle()) }, 0);
        assert_eq!(
            listener.connect(&stop).unwrap_err().kind(),
            io::ErrorKind::Interrupted
        );
    }

    struct TestProcess(Child);

    impl Drop for TestProcess {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    #[test]
    #[ignore = "requires a Windows PowerShell fixture with an embedded trusted signature"]
    fn authority_listener_answers_authenticated_main_and_accepts_reply_ack() {
        assert_signed_main_context(true);
        assert_signed_main_context(false);
    }

    fn assert_signed_main_context(enrolled: bool) {
        let configured = if enrolled { "$true" } else { "$false" };
        let executable =
            std::path::PathBuf::from(std::env::var_os("AGENTSTOZ_TEST_SIGNED_POWERSHELL").unwrap());
        let publisher = LockedExecutable::lock(&executable)
            .unwrap()
            .publisher()
            .unwrap();
        let (name, listener) = test_listener();
        let id = new_id();
        let request = encode_service_request(
            &id,
            serde_json::json!({"operation":"community-component-context"}),
        )
        .unwrap();
        let payload = b64(&request).replace('-', "+").replace('_', "/");
        let payload = format!("{payload}{}", "=".repeat((4 - payload.len() % 4) % 4));
        let script = format!(
            r#"
$ErrorActionPreference = 'Stop'
$pipe = [System.IO.Pipes.NamedPipeClientStream]::new('.', '{name}', 'InOut', 'None', 'Identification')
$pipe.Connect(2500)
try {{
    $bytes = [Convert]::FromBase64String('{payload}')
    $prefix = [BitConverter]::GetBytes([System.Net.IPAddress]::HostToNetworkOrder([int]$bytes.Length))
    $pipe.Write($prefix, 0, 4)
    $pipe.Write($bytes, 0, $bytes.Length)
    $pipe.ReadExactly($prefix, 0, 4)
    $size = [System.Net.IPAddress]::NetworkToHostOrder([BitConverter]::ToInt32($prefix, 0))
    if ($size -lt 2 -or $size -gt 16384) {{ throw 'Invalid authority response size' }}
    $response = [byte[]]::new($size)
    $pipe.ReadExactly($response, 0, $response.Length)
    $reply = [Text.Encoding]::UTF8.GetString($response) | ConvertFrom-Json
    if ($reply.id -ne '{id}' -or !$reply.response.success -or $reply.response.communityProtocolVersion -ne 3 -or $reply.response.configured -ne {configured}) {{
        throw 'Unexpected authority reply'
    }}
    $pipe.WriteByte(6)
    $pipe.Flush()
}} finally {{ $pipe.Dispose() }}
"#
        );
        let stop = event().unwrap();
        let stop_timer = stop.try_clone().unwrap();
        // Also bounds the test if the fixture process exits before connecting.
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(6));
            unsafe { SetEvent(stop_timer.as_raw_handle()) };
        });
        let mut child = TestProcess(
            Command::new(&executable)
                .args(["-NoProfile", "-NonInteractive", "-Command", &script])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .spawn()
                .unwrap(),
        );
        let (_scratch, mut authority) = authority_test_store(enrolled);
        listener
            .serve_authority(&stop, &executable, publisher, &mut authority)
            .unwrap();
        assert!(child.0.wait().unwrap().success());
    }
}
