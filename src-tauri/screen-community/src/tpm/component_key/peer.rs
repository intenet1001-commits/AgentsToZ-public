//! Authenticate the app on the service's local pipe against protected installation settings.
use std::os::windows::io::{AsHandle, AsRawHandle, BorrowedHandle, FromRawHandle, OwnedHandle};
use std::path::Path;
use std::ptr::null_mut;

use windows_sys::Win32::Foundation::WAIT_TIMEOUT;
use windows_sys::Win32::Storage::FileSystem::SYNCHRONIZE;
use windows_sys::Win32::System::Pipes::{
    GetNamedPipeClientProcessId, GetNamedPipeClientSessionId, GetNamedPipeInfo, PIPE_SERVER_END,
};
use windows_sys::Win32::System::Threading::{
    GetProcessId, OpenProcess, WaitForSingleObject, PROCESS_QUERY_INFORMATION,
};

use crate::win::image_identity::LockedExecutable;

use super::{console, rejected, AccessError};

#[derive(Clone, Copy, PartialEq, Eq)]
struct PipeClient {
    process_id: u32,
    session_id: u32,
}

impl PipeClient {
    fn read(server: BorrowedHandle<'_>) -> Result<Self, AccessError> {
        let handle = server.as_raw_handle();
        let mut flags = 0;
        let mut process_id = 0;
        let mut session_id = 0;
        unsafe {
            if GetNamedPipeInfo(handle, &mut flags, null_mut(), null_mut(), null_mut()) == 0
                || flags & PIPE_SERVER_END == 0
                || GetNamedPipeClientProcessId(handle, &mut process_id) == 0
                || process_id == 0
                || GetNamedPipeClientSessionId(handle, &mut session_id) == 0
                || session_id == u32::MAX
            {
                return Err(rejected("PIPE_PEER"));
            }
        }
        Ok(Self {
            process_id,
            session_id,
        })
    }
}

pub struct VerifiedAuthorityPeer<'pipe> {
    server: BorrowedHandle<'pipe>,
    client: PipeClient,
    process: OwnedHandle,
    _image: LockedExecutable,
}

impl<'pipe> VerifiedAuthorityPeer<'pipe> {
    /// The service supplies the server end of its local-only pipe, and the path and SHA-256
    /// publisher thumbprint from the machine installation. Request data supplies none of these.
    pub fn authenticate(
        server: BorrowedHandle<'pipe>,
        installed_main: &Path,
        publisher_pin: [u8; 32],
    ) -> Result<Self, AccessError> {
        let client = PipeClient::read(server)?;
        let handle = unsafe {
            OpenProcess(
                PROCESS_QUERY_INFORMATION | SYNCHRONIZE,
                0,
                client.process_id,
            )
        };
        if handle.is_null() {
            return Err(rejected("PIPE_PEER"));
        }
        let process = unsafe { OwnedHandle::from_raw_handle(handle) };
        let image = LockedExecutable::lock(installed_main).map_err(|_| rejected("PIPE_IMAGE"))?;
        image
            .verify_running_publisher(process.as_handle(), publisher_pin)
            .map_err(|_| rejected("PIPE_IMAGE"))?;
        let verified = Self {
            server,
            client,
            process,
            _image: image,
        };
        verified.require_connection()?;
        Ok(verified)
    }

    pub(crate) fn require_connection(&self) -> Result<(), AccessError> {
        let handle = self.process.as_raw_handle();
        if unsafe { WaitForSingleObject(handle, 0) } != WAIT_TIMEOUT
            || unsafe { GetProcessId(handle) } != self.client.process_id
            || PipeClient::read(self.server)? != self.client
        {
            return Err(rejected("PIPE_PEER"));
        }
        Ok(())
    }

    pub(super) fn require_pipe_account(
        &self,
        sid: Option<windows_sys::Win32::Security::PSID>,
    ) -> Result<(), AccessError> {
        self.require_connection()?;
        super::identity::verify_pipe_user(self.server, sid, self.client.session_id)?;
        self.require_connection()
    }

    pub(super) fn local_enrollment_user(&self) -> Result<String, AccessError> {
        self.require_console()?;
        let user = super::identity::pipe_user_sid(self.server, self.client.session_id)?;
        self.require_console()?;
        Ok(user)
    }

    pub(super) fn process(&self) -> &OwnedHandle {
        &self.process
    }

    pub(crate) fn require_console(&self) -> Result<(), AccessError> {
        self.require_connection()?;
        console::require_unlocked_console(self.client.session_id)?;
        self.require_connection()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::OpenOptions;
    use std::process::{Child, Command, Stdio};
    use std::time::{Duration, Instant};
    use windows_sys::Win32::Foundation::{
        GetLastError, ERROR_PIPE_CONNECTED, ERROR_PIPE_LISTENING, INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::Storage::FileSystem::PIPE_ACCESS_DUPLEX;
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, PIPE_NOWAIT,
        PIPE_REJECT_REMOTE_CLIENTS,
    };

    fn local_server() -> (String, String, OwnedHandle) {
        let name = format!("AgentsToZ-AuthorityPeerTest-{}", crate::value::new_id());
        let path = format!(r"\\.\pipe\{name}");
        let wide = super::super::wide(&path);
        let raw = unsafe {
            CreateNamedPipeW(
                wide.as_ptr(),
                PIPE_ACCESS_DUPLEX,
                PIPE_NOWAIT | PIPE_REJECT_REMOTE_CLIENTS,
                1,
                1024,
                1024,
                0,
                null_mut(),
            )
        };
        assert_ne!(raw, INVALID_HANDLE_VALUE);
        (name, path, unsafe { OwnedHandle::from_raw_handle(raw) })
    }

    fn wait_for_client(server: &OwnedHandle) {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if unsafe { ConnectNamedPipe(server.as_raw_handle(), null_mut()) } != 0 {
                return;
            }
            let code = unsafe { GetLastError() };
            if code == ERROR_PIPE_CONNECTED {
                return;
            }
            assert_eq!(code, ERROR_PIPE_LISTENING);
            assert!(
                Instant::now() < deadline,
                "local pipe client did not connect"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn authority_peer_recognizes_only_a_connected_server_and_rejects_unsigned_image() {
        let (_, path, server) = local_server();
        assert!(PipeClient::read(server.as_handle()).is_err());
        let client = OpenOptions::new()
            .read(true)
            .write(true)
            .open(path)
            .unwrap();
        wait_for_client(&server);
        assert!(PipeClient::read(client.as_handle()).is_err());
        assert_eq!(
            PipeClient::read(server.as_handle()).unwrap().process_id,
            std::process::id()
        );
        let image = std::env::current_exe().unwrap();
        assert!(matches!(
            VerifiedAuthorityPeer::authenticate(server.as_handle(), &image, [0; 32]),
            Err(AccessError::Signer(code)) if code == "COMPONENT_TPM_PIPE_IMAGE"
        ));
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
    fn authority_peer_binds_the_signed_client_and_rejects_pin_mismatch_and_disconnect() {
        let executable =
            std::path::PathBuf::from(std::env::var_os("AGENTSTOZ_TEST_SIGNED_POWERSHELL").unwrap());
        let publisher = LockedExecutable::lock(&executable)
            .expect("lock the installed test executable")
            .publisher()
            .expect("verify the installed test executable publisher");
        let (name, _, server) = local_server();
        let script = format!(
            "$pipe = New-Object System.IO.Pipes.NamedPipeClientStream('.', '{name}', [System.IO.Pipes.PipeDirection]::InOut); $pipe.Connect(4000); try {{ [void]$pipe.ReadByte() }} finally {{ $pipe.Dispose() }}"
        );
        let client = TestProcess(
            Command::new(&executable)
                .args(["-NoProfile", "-NonInteractive", "-Command", &script])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap(),
        );
        wait_for_client(&server);
        let peer = VerifiedAuthorityPeer::authenticate(server.as_handle(), &executable, publisher)
            .unwrap();
        assert_eq!(peer.client.process_id, client.0.id());
        assert!(peer.require_connection().is_ok());
        let mut authority = crate::component_proof::authority::tests::recover_native_test_binding();
        let id = crate::value::new_id();
        let request = crate::component_proof::authority::encode_service_request(
            &id,
            serde_json::json!({"operation":"community-component-context"}),
        )
        .unwrap();
        let reply = authority
            .dispatch_windows_frame(&peer, &request, |_| {
                panic!("a read must never persist a lease")
            })
            .unwrap();
        let context =
            crate::component_proof::authority::decode_service_response(&id, &reply).unwrap();
        assert_eq!(context["success"], true);
        assert_eq!(context["communityProtocolVersion"], 3);
        let refused = authority.dispatch_windows(
            &peer,
            &serde_json::json!({"operation":"arbitrary-command"}),
            |_| panic!("an unsupported request must never reach the store"),
        );
        assert_eq!(refused["code"], "operation-not-allowed");
        let mut wrong_pin = publisher;
        wrong_pin[0] ^= 1;
        assert!(matches!(
            VerifiedAuthorityPeer::authenticate(server.as_handle(), &executable, wrong_pin),
            Err(AccessError::Signer(code)) if code == "COMPONENT_TPM_PIPE_IMAGE"
        ));
        let same_bytes = std::env::temp_dir().join(format!(
            "AgentsToZ-AuthorityPeerTest-{}.exe",
            crate::value::new_id()
        ));
        std::fs::copy(&executable, &same_bytes).unwrap();
        let refused = matches!(
            VerifiedAuthorityPeer::authenticate(server.as_handle(), &same_bytes, publisher),
            Err(AccessError::Signer(code)) if code == "COMPONENT_TPM_PIPE_IMAGE"
        );
        std::fs::remove_file(&same_bytes).unwrap();
        assert!(
            refused,
            "the same bytes must not substitute for the loaded image"
        );
        assert_ne!(unsafe { DisconnectNamedPipe(server.as_raw_handle()) }, 0);
        assert!(peer.require_connection().is_err());
        let refused = authority.dispatch_windows(
            &peer,
            &serde_json::json!({"operation":"community-component-context"}),
            |_| panic!("a disconnected peer must never reach the store"),
        );
        assert_eq!(refused["success"], false);
    }
}
