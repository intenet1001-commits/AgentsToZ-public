//! A durable reservation and authenticated owner binding for Windows Workrooms.
//! Keep the registry under the trusted app-data directory. Records contain connection identity only.

use super::image_identity::{file_id, LockedExecutable};
use super::workroom_pipe;
use serde_json::{json, Value};
use sha2::{Digest as _, Sha256};
use std::fs::{self, File, OpenOptions, ReadDir};
use std::io::{self, Read, Write};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};
use windows_sys::Win32::Foundation::LocalFree;
use windows_sys::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
};
use windows_sys::Win32::Storage::FileSystem::{
    GetFileInformationByHandle, MoveFileExW, BY_HANDLE_FILE_INFORMATION,
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, FILE_SHARE_WRITE,
    MOVEFILE_WRITE_THROUGH,
};

const SUBDIR: &str = "workroom-windows-v1";
const MAX_SEALED_BYTES: usize = 4096;
const MAX_CLEAR_BYTES: usize = 2048;
const PROTOCOL: &str = "workroom-pty-owner-v1";

fn invalid() -> io::Error {
    io::ErrorKind::InvalidData.into()
}
fn denied() -> io::Error {
    io::ErrorKind::PermissionDenied.into()
}
fn random() -> io::Result<[u8; 32]> {
    let mut bytes = [0; 32];
    getrandom::getrandom(&mut bytes).map_err(|error| io::Error::other(error.to_string()))?;
    Ok(bytes)
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut text = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        write!(text, "{byte:02x}").expect("writing to String does not fail");
    }
    text
}
fn hex_digit(byte: u8) -> bool {
    byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)
}
fn digest(value: &Value) -> io::Result<[u8; 32]> {
    let text = value.as_str().ok_or_else(invalid)?;
    if text.len() != 64 || !text.bytes().all(hex_digit) {
        return Err(invalid());
    }
    let mut bytes = [0; 32];
    for (i, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[2 * i..2 * i + 2], 16).map_err(|_| invalid())?;
    }
    Ok(bytes)
}
fn uuid(text: &str) -> bool {
    text.len() == 36
        && text
            .bytes()
            .enumerate()
            .all(|(offset, value)| match offset {
                8 | 13 | 18 | 23 => value == b'-',
                _ => hex_digit(value),
            })
}
fn positive_pid(value: &Value) -> io::Result<u32> {
    value
        .as_u64()
        .and_then(|pid| u32::try_from(pid).ok())
        .filter(|pid| *pid != 0)
        .ok_or_else(invalid)
}

/// The existing Workroom fingerprint is computed over the registered project, account and launch.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkroomRegistration {
    session_id: String,
    owner_id: String,
    fingerprint: [u8; 32],
    subject: Option<Value>,
}

impl WorkroomRegistration {
    pub fn new(session_id: String, owner_id: String, fingerprint: [u8; 32]) -> io::Result<Self> {
        if !uuid(&session_id) || !uuid(&owner_id) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        Ok(Self {
            session_id,
            owner_id,
            fingerprint,
            subject: None,
        })
    }
    pub fn with_subject(mut self, subject: Value) -> io::Result<Self> {
        const KEYS: &[&str] = &[
            "targetId",
            "agent",
            "accountId",
            "createdAt",
            "targetFingerprint",
            "accountFingerprint",
            "launchFingerprint",
        ];
        let fields = subject.as_object().ok_or_else(invalid)?;
        if fields.len() != KEYS.len()
            || !KEYS.iter().all(|key| {
                fields
                    .get(*key)
                    .and_then(Value::as_str)
                    .is_some_and(|text| !text.is_empty() && text.len() <= 200)
            })
        {
            return Err(invalid());
        }
        self.subject = Some(subject);
        Ok(self)
    }

    pub fn subject(&self) -> Option<Value> {
        let mut details = self.subject.clone()?;
        details["sessionId"] = json!(self.session_id);
        details["ownerId"] = json!(self.owner_id);
        details["sessionFingerprint"] = json!(hex(&self.fingerprint));
        Some(details)
    }

    pub fn fingerprint_hex(&self) -> String {
        hex(&self.fingerprint)
    }

    fn json(&self) -> Value {
        let mut value = json!({"version":1,"session":self.session_id,"owner":self.owner_id,"fingerprint":hex(&self.fingerprint)});
        if let Some(subject) = &self.subject {
            value["subject"] = subject.clone();
        }
        value
    }
    fn parse(value: &Value) -> io::Result<Self> {
        let subject = value.get("subject");
        if value.as_object().map(|record| record.len()) != Some(4 + usize::from(subject.is_some()))
            || value["version"] != 1
        {
            return Err(invalid());
        }
        let registration = Self::new(
            value["session"].as_str().ok_or_else(invalid)?.to_owned(),
            value["owner"].as_str().ok_or_else(invalid)?.to_owned(),
            digest(&value["fingerprint"])?,
        )?;
        match subject {
            Some(subject) => registration.with_subject(subject.clone()),
            None => Ok(registration),
        }
    }
}

struct PipeBinding {
    id: [u8; 32],
    key: [u8; 32],
    pid: u32,
}
impl PipeBinding {
    fn status(&self, registration: &WorkroomRegistration) -> io::Result<(Value, u32, u32)> {
        let bytes =
            self.request(br#"{"operation":{"operation":"status"},"controllerId":null}"#.to_vec())?;
        let status: Value = serde_json::from_slice(&bytes)?;
        if status["protocol"] != PROTOCOL
            || status["ownerId"] != registration.owner_id
            || status["status"] != 200
            || status["sessionFingerprint"] != hex(&registration.fingerprint)
            || status["closing"] != false
            || status["stableChunks"] != true
            || !status["controllerEpoch"]
                .as_u64()
                .is_some_and(|value| value < 9_007_199_254_740_991)
            || status.get("exitCode") != Some(&Value::Null)
        {
            return Err(denied());
        }
        let worker = positive_pid(&status["ownerPid"])?;
        let child = positive_pid(&status["childPid"])?;
        if worker == self.pid || child == self.pid || worker == child {
            return Err(denied());
        }
        Ok((status, worker, child))
    }
    fn request(&self, bytes: Vec<u8>) -> io::Result<Vec<u8>> {
        workroom_pipe::request(&self.id, &self.key, self.pid, bytes)
    }
}

/// No capability is ever exported in a reply or startup listing.
pub struct WindowsWorkroomConnection {
    pipe: PipeBinding,
    status: Value,
}
impl WindowsWorkroomConnection {
    pub fn status(&self) -> &Value {
        &self.status
    }
    pub fn request(&self, bytes: Vec<u8>) -> io::Result<Vec<u8>> {
        self.pipe.request(bytes)
    }
}

pub struct WindowsWorkroomRegistry {
    root: PathBuf,
    identity: [u8; 32],
    _directories: Vec<File>,
}
impl WindowsWorkroomRegistry {
    pub fn open(app_data: &Path, create: bool) -> io::Result<Self> {
        let root = app_data.join(SUBDIR);
        // Keep path components against replacement, but permit child file creation and publication.
        let parent_guard =
            LockedExecutable::lock_ancestors(&root, FILE_SHARE_READ | FILE_SHARE_WRITE)?;
        if create {
            match fs::create_dir(&root) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
        }
        let registry = LockedExecutable::lock_ancestors(
            &root.join("record"),
            FILE_SHARE_READ | FILE_SHARE_WRITE,
        )?;
        let directory = registry.last().ok_or_else(denied)?;
        let (volume, object) = file_id(directory)?;
        let mut hash = Sha256::new();
        hash.update(b"agentstoz-workroom-registry-v1\0");
        hash.update(volume.to_be_bytes());
        hash.update(object);
        drop(parent_guard);
        Ok(Self {
            root,
            identity: hash.finalize().into(),
            _directories: registry,
        })
    }

    pub fn reserve(&self, registration: &WorkroomRegistration) -> io::Result<()> {
        self.write(&registration.session_id, "start", registration.json())
    }

    /// The broker takes this one-time claim before launching a worker, even if invoked twice.
    pub fn claim_launch(&self, registration: &WorkroomRegistration) -> io::Result<()> {
        self.confirm_reservation(registration)?;
        self.write(&registration.session_id, "launch", registration.json())
    }

    /// A still-unresolved reservation blocks another launch using the same Workroom id.
    pub fn has_reservation(&self, session_id: &str) -> io::Result<bool> {
        match self.read(session_id, "start") {
            Ok(value) if WorkroomRegistration::parse(&value)?.session_id == session_id => Ok(true),
            Ok(_) => Err(denied()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(error),
        }
    }

    pub fn registration(&self, session_id: &str) -> io::Result<WorkroomRegistration> {
        let record = WorkroomRegistration::parse(&self.read(session_id, "start")?)?;
        if record.session_id != session_id {
            return Err(denied());
        }
        Ok(record)
    }

    /// After admission, publish only an owner that authenticated and answered for this reservation.
    pub fn publish(
        &self,
        registration: &WorkroomRegistration,
        pipe_id: [u8; 32],
        key: [u8; 32],
        pid: u32,
    ) -> io::Result<()> {
        self.confirm_reservation(registration)?;
        let pipe = PipeBinding {
            id: pipe_id,
            key,
            pid,
        };
        let (_, worker, child) = pipe.status(registration)?;
        self.write(&registration.session_id,"owner",json!({
            "registration":registration.json(),"pipe":hex(&pipe.id),"key":hex(&pipe.key),"pid":pid,"worker":worker,"child":child
        }))
    }

    /// Streams only candidate IDs. A candidate is not a live or authorized session.
    pub fn candidates(
        &self,
    ) -> io::Result<impl Iterator<Item = io::Result<String>> + Send + 'static> {
        fn ids(dir: ReadDir) -> impl Iterator<Item = io::Result<String>> {
            dir.filter_map(|entry| match entry {
                Err(error) => Some(Err(error)),
                Ok(entry) => {
                    let filename = entry.file_name().into_string().ok()?;
                    let session_id = filename.strip_suffix(".owner")?;
                    uuid(session_id).then(|| Ok(session_id.to_owned()))
                }
            })
        }
        Ok(ids(fs::read_dir(&self.root)?))
    }

    /// Read-only: checks the exact reservation, authenticated pipe, worker and terminal before attach.
    pub fn recover(
        &self,
        registration: &WorkroomRegistration,
    ) -> io::Result<WindowsWorkroomConnection> {
        self.confirm_reservation(registration)?;
        let record = self.read(&registration.session_id, "owner")?;
        if record.as_object().map(|value| value.len()) != Some(6)
            || WorkroomRegistration::parse(&record["registration"])? != *registration
        {
            return Err(denied());
        }
        let pipe = PipeBinding {
            id: digest(&record["pipe"])?,
            key: digest(&record["key"])?,
            pid: positive_pid(&record["pid"])?,
        };
        let (status, worker, child) = pipe.status(registration)?;
        if worker != positive_pid(&record["worker"])? || child != positive_pid(&record["child"])? {
            return Err(denied());
        }
        Ok(WindowsWorkroomConnection { pipe, status })
    }

    fn confirm_reservation(&self, registration: &WorkroomRegistration) -> io::Result<()> {
        let saved = WorkroomRegistration::parse(&self.read(&registration.session_id, "start")?)?;
        if saved != *registration {
            return Err(denied());
        }
        Ok(())
    }
    fn path(&self, session_id: &str, kind: &str) -> io::Result<PathBuf> {
        if !uuid(session_id) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        Ok(self.root.join(format!("{session_id}.{kind}")))
    }
    fn entropy(&self, session_id: &str, kind: &str) -> [u8; 32] {
        let mut hash = Sha256::new();
        hash.update(self.identity);
        hash.update(session_id.as_bytes());
        hash.update(kind.as_bytes());
        hash.finalize().into()
    }
    fn read(&self, session_id: &str, kind: &str) -> io::Result<Value> {
        let path = self.path(session_id, kind)?;
        let file = OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)?;
        let meta = file.metadata()?;
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        if !meta.is_file()
            || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
            || !(1..=MAX_SEALED_BYTES as u64).contains(&meta.len())
            || unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
            || info.nNumberOfLinks != 1
        {
            return Err(denied());
        }
        let mut bytes = Vec::with_capacity(meta.len() as usize);
        file.take(meta.len() + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 != meta.len() {
            return Err(invalid());
        }
        let clear = dpapi(&bytes, &self.entropy(session_id, kind), false)?;
        Ok(serde_json::from_slice(&clear)?)
    }
    fn write(&self, session_id: &str, kind: &str, record: Value) -> io::Result<()> {
        let path = self.path(session_id, kind)?;
        let clear = serde_json::to_vec(&record)?;
        let bytes = dpapi(&clear, &self.entropy(session_id, kind), true)?;
        let staging = self.root.join(format!("{}.tmp", hex(&random()?)));
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .share_mode(0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(&staging)?;
        let pending = file.write_all(&bytes).and_then(|()| file.sync_all());
        drop(file);
        let result = pending.and_then(|()| {
            let source: Vec<_> = staging.as_os_str().encode_wide().chain([0]).collect();
            let destination: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
            // No replacement flag: a previous reservation or publication wins.
            if unsafe {
                MoveFileExW(
                    source.as_ptr(),
                    destination.as_ptr(),
                    MOVEFILE_WRITE_THROUGH,
                )
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
        if result.is_err() {
            let _ = fs::remove_file(&staging);
        }
        result
    }
}

struct ProtectedBlob(CRYPT_INTEGER_BLOB);
impl Drop for ProtectedBlob {
    fn drop(&mut self) {
        if !self.0.pbData.is_null() {
            unsafe { LocalFree(self.0.pbData.cast()) };
        }
    }
}
fn dpapi(bytes: &[u8], entropy: &[u8; 32], protect: bool) -> io::Result<Vec<u8>> {
    let (input_limit, output_limit) = if protect {
        (MAX_CLEAR_BYTES, MAX_SEALED_BYTES)
    } else {
        (MAX_SEALED_BYTES, MAX_CLEAR_BYTES)
    };
    if !(1..=input_limit).contains(&bytes.len()) {
        return Err(invalid());
    }
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len() as u32,
        pbData: bytes.as_ptr().cast_mut(),
    };
    let optional = CRYPT_INTEGER_BLOB {
        cbData: entropy.len() as u32,
        pbData: entropy.as_ptr().cast_mut(),
    };
    let mut output = ProtectedBlob(CRYPT_INTEGER_BLOB::default());
    let success = unsafe {
        if protect {
            CryptProtectData(
                &input,
                null(),
                &optional,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output.0,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                &optional,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output.0,
            )
        }
    };
    if success == 0 {
        return Err(io::Error::last_os_error());
    }
    let count = output.0.cbData as usize;
    if output.0.pbData.is_null() || !(1..=output_limit).contains(&count) {
        return Err(invalid());
    }
    Ok(unsafe { std::slice::from_raw_parts(output.0.pbData, count) }.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Scratch(PathBuf);
    impl Scratch {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("atz-registry-{}", hex(&random().unwrap())));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn registration(session: &str) -> WorkroomRegistration {
        WorkroomRegistration::new(
            session.to_owned(),
            "fc90732d-f350-45d6-a0f7-bec12f5cfce1".into(),
            [42; 32],
        )
        .unwrap()
    }

    #[test]
    fn reservation_survives_reopen_and_rejects_copies_and_second_starts() {
        let app = Scratch::new();
        let first = registration("1880cdd9-5ac2-4bf1-a87d-4b4be40e497f");
        let other = registration("26418b25-695b-4578-8548-2c0c438ac3d5");
        let store = WindowsWorkroomRegistry::open(&app.0, true).unwrap();
        assert!(!store.has_reservation(&first.session_id).unwrap());
        store.reserve(&first).unwrap();
        assert!(store.reserve(&first).is_err());
        assert!(!store.candidates().unwrap().any(|_| true));
        let path = store.path(&first.session_id, "start").unwrap();
        let record = fs::read(&path).unwrap();
        assert!(!record
            .windows(first.owner_id.len())
            .any(|chunk| chunk == first.owner_id.as_bytes()));
        fs::copy(&path, store.path(&other.session_id, "start").unwrap()).unwrap();
        assert!(store.has_reservation(&other.session_id).is_err());
        fs::copy(&path, store.path(&first.session_id, "owner").unwrap()).unwrap();
        assert!(store.recover(&first).is_err());
        drop(store);
        let reopened = WindowsWorkroomRegistry::open(&app.0, false).unwrap();
        assert!(reopened.has_reservation(&first.session_id).unwrap());
        assert!(reopened.confirm_reservation(&first).is_ok());
        let second_app = Scratch::new();
        let second_root = WindowsWorkroomRegistry::open(&second_app.0, true).unwrap();
        fs::copy(&path, second_root.path(&first.session_id, "start").unwrap()).unwrap();
        assert!(second_root.has_reservation(&first.session_id).is_err());
    }

    #[test]
    fn an_owner_can_claim_a_reserved_launch_only_once() {
        let app = Scratch::new();
        let original = registration("f7fb3ea4-38c9-4cda-8047-de6dff4d0439");
        let first = WindowsWorkroomRegistry::open(&app.0, true).unwrap();
        assert!(first.claim_launch(&original).is_err());
        first.reserve(&original).unwrap();
        let second = WindowsWorkroomRegistry::open(&app.0, false).unwrap();
        let mut other = original.clone();
        other.fingerprint = [55; 32];
        assert!(second.claim_launch(&other).is_err());
        first.claim_launch(&original).unwrap();
        assert!(second.claim_launch(&original).is_err());
    }

    #[test]
    fn invalid_paths_and_oversized_sealed_files_do_not_become_new_sessions() {
        let app = Scratch::new();
        let store = WindowsWorkroomRegistry::open(&app.0, true).unwrap();
        assert!(store.has_reservation("../target").is_err());
        let target = registration("efd906fb-0f98-4210-921e-eda658a04861");
        fs::write(
            store.path(&target.session_id, "start").unwrap(),
            vec![0; MAX_SEALED_BYTES + 1],
        )
        .unwrap();
        assert!(store.has_reservation(&target.session_id).is_err());
        assert!(store.reserve(&target).is_err());
    }
}
