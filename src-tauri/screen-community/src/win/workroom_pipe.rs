//! One authenticated request and reply per local connection to an independent Workroom owner.

use super::logon_pipe::logon_security;
use super::pipe_io::{complete, event, transfer};
use hmac::{Hmac, Mac};
use sha2::Sha256;
use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::ptr::{null, null_mut};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{
    GetLastError, ERROR_FILE_NOT_FOUND, ERROR_IO_PENDING, ERROR_PIPE_BUSY, ERROR_PIPE_CONNECTED,
    HANDLE, INVALID_HANDLE_VALUE, WAIT_TIMEOUT,
};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED, OPEN_EXISTING,
    PIPE_ACCESS_DUPLEX,
};
use windows_sys::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, GetNamedPipeClientProcessId,
    GetNamedPipeServerProcessId, WaitNamedPipeW, PIPE_REJECT_REMOTE_CLIENTS,
};
use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject};
use windows_sys::Win32::System::IO::OVERLAPPED;

const DOMAIN: &[u8] = b"agentstoz-workroom-pipe-v1\0";
pub const MAX_REQUEST: usize = 148_480;
pub const MAX_REPLY: usize = 16 * 1024;
const EXCHANGE_TIMEOUT: Duration = Duration::from_secs(2);
const ACKNOWLEDGED: u8 = 0x01;

type Digest = [u8; 32];

fn wide_pipe_name(id: &Digest) -> Vec<u16> {
    let mut path = String::from(r"\\.\pipe\AgentsToZ-workroom-");
    use std::fmt::Write as _;
    for byte in id {
        write!(path, "{byte:02x}").expect("writing to String does not fail");
    }
    path.encode_utf16().chain([0]).collect()
}

fn owned(raw: HANDLE) -> io::Result<OwnedHandle> {
    if raw.is_null() || raw == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { OwnedHandle::from_raw_handle(raw) })
}

fn nonce() -> io::Result<Digest> {
    let mut bytes = [0; 32];
    getrandom::getrandom(&mut bytes).map_err(|error| io::Error::other(error.to_string()))?;
    Ok(bytes)
}

fn peer_pid(pipe: &OwnedHandle, client: bool) -> io::Result<u32> {
    let mut pid = 0;
    let success = unsafe {
        if client {
            GetNamedPipeServerProcessId(pipe.as_raw_handle(), &mut pid)
        } else {
            GetNamedPipeClientProcessId(pipe.as_raw_handle(), &mut pid)
        }
    };
    if success == 0 {
        return Err(io::Error::last_os_error());
    }
    if pid == 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(pid)
}

struct PeerProof<'a> {
    id: &'a Digest,
    key: &'a Digest,
    client_pid: u32,
    server_pid: u32,
    client_nonce: Digest,
    server_nonce: Digest,
}

impl PeerProof<'_> {
    fn mac(&self, direction: &[u8], bytes: &[u8]) -> Hmac<Sha256> {
        let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(self.key).expect("fixed HMAC key");
        for field in [
            DOMAIN,
            direction,
            self.id.as_slice(),
            &self.client_pid.to_be_bytes(),
            &self.server_pid.to_be_bytes(),
            &self.client_nonce,
            &self.server_nonce,
            bytes,
        ] {
            mac.update(field);
        }
        mac
    }

    fn tag(&self, direction: &[u8], bytes: &[u8]) -> Digest {
        self.mac(direction, bytes).finalize().into_bytes().into()
    }

    fn verify(&self, direction: &[u8], bytes: &[u8], expected: &Digest) -> io::Result<()> {
        self.mac(direction, bytes)
            .verify_slice(expected)
            .map_err(|_| io::ErrorKind::PermissionDenied.into())
    }
}

struct Exchange<'a> {
    pipe: &'a OwnedHandle,
    stop: &'a OwnedHandle,
    deadline: Instant,
}

impl Exchange<'_> {
    fn transfer(&self, bytes: &mut [u8], writing: bool) -> io::Result<()> {
        transfer(self.pipe, self.stop, bytes, writing, Some(self.deadline))
    }

    fn send_frame(
        &self,
        mut bytes: Vec<u8>,
        limit: usize,
        proof: &PeerProof,
        direction: &[u8],
    ) -> io::Result<()> {
        if !(1..=limit).contains(&bytes.len()) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let mut length = (bytes.len() as u32).to_be_bytes();
        let mut tag = proof.tag(direction, &bytes);
        self.transfer(&mut length, true)?;
        self.transfer(&mut bytes, true)?;
        self.transfer(&mut tag, true)
    }

    fn read_frame(&self, limit: usize, proof: &PeerProof, direction: &[u8]) -> io::Result<Vec<u8>> {
        let mut header = [0; 4];
        self.transfer(&mut header, false)?;
        let length = u32::from_be_bytes(header) as usize;
        if !(1..=limit).contains(&length) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let mut bytes = vec![0; length];
        let mut tag = [0; 32];
        self.transfer(&mut bytes, false)?;
        self.transfer(&mut tag, false)?;
        proof.verify(direction, &bytes, &tag)?;
        Ok(bytes)
    }
}

pub struct WindowsWorkroomPipe {
    id: Digest,
    key: Digest,
    pipe: OwnedHandle,
}

impl WindowsWorkroomPipe {
    /// Creates exactly one local instance before advertising the owner as ready.
    pub fn bind(id: Digest, key: Digest) -> io::Result<Self> {
        let descriptor = logon_security()?;
        let attributes = descriptor.attributes();
        let pipe = owned(unsafe {
            CreateNamedPipeW(
                wide_pipe_name(&id).as_ptr(),
                PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE | FILE_FLAG_OVERLAPPED,
                PIPE_REJECT_REMOTE_CLIENTS,
                1,
                4096,
                4096,
                0,
                &attributes,
            )
        })?;
        Ok(Self { id, key, pipe })
    }

    /// Waits for one client. A broken, slow or unauthorized peer affects only this exchange.
    /// An event supplied by the owner stops the wait without releasing buffers still in use by Windows.
    pub fn serve_one(
        &mut self,
        stop: &OwnedHandle,
        handle: impl FnOnce(Vec<u8>) -> io::Result<Vec<u8>>,
    ) -> io::Result<()> {
        self.serve_one_verified(stop, None, |_| Ok(()), handle)
    }

    /// A bootstrap exchange also identifies the exact peer before receiving any request.
    pub fn serve_one_verified(
        &mut self,
        stop: &OwnedHandle,
        accept_until: Option<Instant>,
        verify: impl FnOnce(u32) -> io::Result<()>,
        handle: impl FnOnce(Vec<u8>) -> io::Result<Vec<u8>>,
    ) -> io::Result<()> {
        if unsafe { WaitForSingleObject(stop.as_raw_handle(), 0) } != WAIT_TIMEOUT {
            return Err(io::ErrorKind::Interrupted.into());
        }
        let event = event()?;
        let mut operation = OVERLAPPED {
            hEvent: event.as_raw_handle(),
            ..Default::default()
        };
        let raw = self.pipe.as_raw_handle();
        if unsafe { ConnectNamedPipe(raw, &mut operation) } == 0 {
            match unsafe { GetLastError() } {
                ERROR_IO_PENDING => {
                    unsafe { complete(&self.pipe, stop, &operation, accept_until)? };
                }
                ERROR_PIPE_CONNECTED => {}
                _ => return Err(io::Error::last_os_error()),
            }
        }
        let result = peer_pid(&self.pipe, false).and_then(|pid| {
            verify(pid)?;
            self.exchange(stop, pid, handle)
        });
        unsafe { DisconnectNamedPipe(raw) };
        result
    }

    fn exchange(
        &self,
        stop: &OwnedHandle,
        client_pid: u32,
        handle: impl FnOnce(Vec<u8>) -> io::Result<Vec<u8>>,
    ) -> io::Result<()> {
        let link = Exchange {
            pipe: &self.pipe,
            stop,
            deadline: Instant::now() + EXCHANGE_TIMEOUT,
        };
        let mut proof = PeerProof {
            id: &self.id,
            key: &self.key,
            client_pid,
            server_pid: std::process::id(),
            client_nonce: [0; 32],
            server_nonce: nonce()?,
        };
        link.transfer(&mut proof.client_nonce, false)?;
        let mut tag = proof.tag(b"hello", &[]);
        link.transfer(&mut proof.server_nonce, true)?;
        link.transfer(&mut tag, true)?;

        let request = link.read_frame(MAX_REQUEST, &proof, b"request")?;
        let reply = handle(request)?;
        link.send_frame(reply, MAX_REPLY, &proof, b"reply")?;
        // DisconnectNamedPipe can discard unread data. The client acknowledges reading the reply.
        let mut ack = [0];
        link.transfer(&mut ack, false)?;
        if ack != [ACKNOWLEDGED] {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(())
    }
}

/// Exchanges bytes with the exact live owner. It never retries a lost or uncertain reply.
pub fn request(id: &Digest, key: &Digest, owner_pid: u32, bytes: Vec<u8>) -> io::Result<Vec<u8>> {
    if owner_pid == 0 || !(1..=MAX_REQUEST).contains(&bytes.len()) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    // SYNCHRONIZE and a stable process handle let a terminating owner cancel in-flight I/O.
    let owner = owned(unsafe { OpenProcess(0x0010_0000, 0, owner_pid) })?;
    request_bound(id, key, bytes, EXCHANGE_TIMEOUT, false, |pid| {
        if pid != owner_pid {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(owner)
    })
}

/// Waits for a scheduled bootstrap server and authenticates its kernel peer before sending any data.
pub fn bootstrap_request(
    id: &Digest,
    key: &Digest,
    bytes: Vec<u8>,
    wait: Duration,
    verify_owner: impl FnOnce(u32) -> io::Result<OwnedHandle>,
) -> io::Result<Vec<u8>> {
    request_bound(id, key, bytes, wait, true, verify_owner)
}

fn request_bound(
    id: &Digest,
    key: &Digest,
    bytes: Vec<u8>,
    wait: Duration,
    wait_for_server: bool,
    verify_owner: impl FnOnce(u32) -> io::Result<OwnedHandle>,
) -> io::Result<Vec<u8>> {
    if !(1..=MAX_REQUEST).contains(&bytes.len()) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let deadline = Instant::now() + wait;
    let name = wide_pipe_name(id);
    let pipe = loop {
        let left = deadline
            .saturating_duration_since(Instant::now())
            .as_millis();
        if left == 0 {
            return Err(io::ErrorKind::TimedOut.into());
        }
        let opened = owned(unsafe {
            CreateFileW(
                name.as_ptr(),
                0x0010_0083, // Data read/write, attributes and synchronize, excluding pipe instance creation.
                0,
                null(),
                OPEN_EXISTING,
                FILE_FLAG_OVERLAPPED | 0x0011_0000, // SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION
                null_mut(),
            )
        });
        match opened {
            Ok(pipe) => break pipe,
            Err(error) if error.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) => {
                // The request has not been written. Wait only for initial admission.
                if unsafe { WaitNamedPipeW(name.as_ptr(), left as u32) } == 0 {
                    return Err(io::Error::last_os_error());
                }
            }
            Err(error)
                if wait_for_server && error.raw_os_error() == Some(ERROR_FILE_NOT_FOUND as i32) =>
            {
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(error) => return Err(error),
        }
    };
    let owner_pid = peer_pid(&pipe, true)?;
    let owner = verify_owner(owner_pid)?;
    if unsafe { WaitForSingleObject(owner.as_raw_handle(), 0) } != WAIT_TIMEOUT {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let link = Exchange {
        pipe: &pipe,
        stop: &owner,
        deadline,
    };
    let mut proof = PeerProof {
        id,
        key,
        client_pid: std::process::id(),
        server_pid: owner_pid,
        client_nonce: nonce()?,
        server_nonce: [0; 32],
    };
    link.transfer(&mut proof.client_nonce, true)?;
    let mut tag = [0; 32];
    link.transfer(&mut proof.server_nonce, false)?;
    link.transfer(&mut tag, false)?;
    proof.verify(b"hello", &[], &tag)?;
    link.send_frame(bytes, MAX_REQUEST, &proof, b"request")?;
    let reply = link.read_frame(MAX_REPLY, &proof, b"reply")?;
    link.transfer(&mut [ACKNOWLEDGED], true)?;
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use windows_sys::Win32::System::Threading::SetEvent;

    #[test]
    fn bootstrap_authenticates_both_kernel_peers_before_dispatch() {
        let id = nonce().unwrap();
        let key = nonce().unwrap();
        let mut listener = WindowsWorkroomPipe::bind(id, key).unwrap();
        let pid = std::process::id();
        let stop = event().unwrap();
        let wait = Duration::from_secs(2);
        let (saw_client, observed_client) = std::sync::mpsc::channel();
        let (saw_server, observed_server) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            let first = listener.serve_one_verified(
                &stop,
                Some(Instant::now() + wait),
                |client| {
                    assert_eq!(client, pid);
                    saw_client.send(()).unwrap();
                    Ok(())
                },
                |_| panic!("the refused server received a request"),
            );
            assert!(first.is_err());
            let second = listener.serve_one_verified(
                &stop,
                Some(Instant::now() + wait),
                |client| {
                    assert_eq!(client, pid);
                    observed_server.recv_timeout(wait).unwrap();
                    Err(io::ErrorKind::PermissionDenied.into())
                },
                |_| panic!("the refused client dispatched data"),
            );
            assert_eq!(second.unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        });
        let refused = bootstrap_request(&id, &key, b"boot".to_vec(), wait, |_| {
            observed_client.recv_timeout(wait).unwrap();
            Err(io::ErrorKind::PermissionDenied.into())
        });
        assert_eq!(refused.unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        let refused = bootstrap_request(&id, &key, b"boot".to_vec(), wait, |owner| {
            assert_eq!(owner, pid);
            let owner = owned(unsafe { OpenProcess(0x0010_0000, 0, owner) })?;
            saw_server.send(()).unwrap();
            Ok(owner)
        });
        assert!(refused.is_err());
        worker.join().unwrap();
    }

    #[test]
    fn denies_wrong_capability_then_accepts_two_requests_and_releases_the_name() {
        let id = nonce().unwrap();
        let key = nonce().unwrap();
        let mut listener = WindowsWorkroomPipe::bind(id, key).unwrap();
        assert!(WindowsWorkroomPipe::bind(id, key).is_err());
        let pid = std::process::id();
        let stop = event().unwrap();
        let worker = std::thread::spawn(move || {
            assert!(listener
                .serve_one(&stop, |_| panic!("unauthenticated request was dispatched"))
                .is_err());
            for expected in [b"first".as_slice(), b"replacement".as_slice()] {
                listener
                    .serve_one(&stop, |bytes| {
                        assert_eq!(bytes, expected);
                        Ok(bytes)
                    })
                    .unwrap();
            }
        });
        assert_eq!(
            request(&id, &nonce().unwrap(), pid, b"denied".to_vec())
                .unwrap_err()
                .kind(),
            io::ErrorKind::PermissionDenied
        );
        for body in [b"first".to_vec(), b"replacement".to_vec()] {
            assert_eq!(request(&id, &key, pid, body.clone()).unwrap(), body);
        }
        worker.join().unwrap();
        assert!(WindowsWorkroomPipe::bind(id, key).is_ok());
    }

    #[test]
    fn a_pending_accept_is_cancelled_and_the_pipe_can_be_bound_again() {
        let id = nonce().unwrap();
        let key = nonce().unwrap();
        let mut listener = WindowsWorkroomPipe::bind(id, key).unwrap();
        let stop = Arc::new(event().unwrap());
        let worker_stop = stop.clone();
        let worker = std::thread::spawn(move || {
            listener.serve_one(&worker_stop, |_| panic!("no client was started"))
        });
        std::thread::sleep(Duration::from_millis(30));
        assert_ne!(unsafe { SetEvent(stop.as_raw_handle()) }, 0);
        let error = worker.join().unwrap().unwrap_err();
        assert!(matches!(
            error.kind(),
            io::ErrorKind::BrokenPipe | io::ErrorKind::Interrupted
        ));
        assert!(WindowsWorkroomPipe::bind(id, key).is_ok());
    }
}
