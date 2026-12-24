//! Durable binding for the single component authority service. Contains no private key.
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::os::windows::io::{AsRawHandle, FromRawHandle};
use std::path::{Component, Path, PathBuf, Prefix};
use std::ptr::null_mut;

use serde_json::{json, Value};
use windows_sys::core::GUID;
use windows_sys::Win32::Foundation::{ERROR_SUCCESS, INVALID_HANDLE_VALUE};
use windows_sys::Win32::Security::Authorization::{GetSecurityInfo, SE_FILE_OBJECT};
use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, GetFileInformationByHandle, MoveFileExW, BY_HANDLE_FILE_INFORMATION, CREATE_NEW,
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE,
    MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, READ_CONTROL,
};
use windows_sys::Win32::System::Com::CoTaskMemFree;
use windows_sys::Win32::UI::Shell::{FOLDERID_ProgramData, SHGetKnownFolderPath};

use crate::access::{Authority, Envelope, Reply};
use crate::component_proof::authority::{unregistered_windows_frame, ComponentAuthorityState};
use crate::enrollment::AccessPlan;
use crate::value::{b64, id, key, object, unb64};

use super::{
    descriptor_matches, rejected, require_no_impersonation, AccessError, KeyDescriptor,
    LocalMemory, ServiceComponentKey, ServiceSid, VerifiedAuthorityPeer, DESCRIPTOR_INFO,
};

pub(super) const DIRECTORY: &str = "AgentsToZCommunityAuthority";
const RECORD: &str = "binding-v1.json";
const PENDING: &str = "pending-enrollment-v1.json";
const MAX_PREPARATION: u64 = 512;
const MAX_RECORD: u64 = 72_000;

fn denied() -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        "Windows authority store identity mismatch",
    )
}

fn invalid() -> io::Error {
    io::ErrorKind::InvalidData.into()
}

fn wide_path(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain(Some(0)).collect()
}

pub(super) fn known_program_data() -> io::Result<PathBuf> {
    known_folder(&FOLDERID_ProgramData)
}

pub(super) fn known_folder(folder: &GUID) -> io::Result<PathBuf> {
    let mut path = null_mut();
    let status = unsafe { SHGetKnownFolderPath(folder, 0, null_mut(), &mut path) };
    if path.is_null() {
        return Err(denied());
    }
    if status != 0 {
        unsafe { CoTaskMemFree(path.cast()) };
        return Err(denied());
    }
    let path_pointer = windows::core::PCWSTR(path);
    let path_text = unsafe { path_pointer.as_wide() };
    let result = PathBuf::from(std::ffi::OsString::from_wide(path_text));
    unsafe { CoTaskMemFree(path.cast()) };
    Ok(result)
}

pub(super) fn open_plain_directory(path: &Path) -> io::Result<File> {
    let handle = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES | READ_CONTROL)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let metadata = handle.metadata()?;
    if !metadata.is_dir() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(denied());
    }
    Ok(handle)
}

pub(super) fn lock_plain_directory_chain(directory: &Path) -> io::Result<Vec<File>> {
    let mut components = directory.components();
    if !matches!(components.next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
        || components.next() != Some(Component::RootDir)
        || !components.all(|component| matches!(component, Component::Normal(name) if !name.to_string_lossy().contains(':')))
        || directory.file_name().is_none()
    {
        return Err(denied());
    }
    let ancestors: Vec<_> = directory
        .ancestors()
        .take_while(|path| path.file_name().is_some())
        .collect();
    ancestors.into_iter().rev().map(open_plain_directory).collect()
}

pub(super) fn check_single_link_file(file: &File) -> io::Result<()> {
    let metadata = file.metadata()?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    if !metadata.is_file()
        || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
        || info.nNumberOfLinks != 1
    {
        return Err(denied());
    }
    Ok(())
}

pub(super) fn verify_policy(handle: &File, expected: &ServiceSid) -> io::Result<()> {
    let mut descriptor = null_mut();
    let status = unsafe {
        GetSecurityInfo(
            handle.as_raw_handle(),
            SE_FILE_OBJECT,
            DESCRIPTOR_INFO,
            null_mut(),
            null_mut(),
            null_mut(),
            null_mut(),
            &mut descriptor,
        )
    };
    if status != ERROR_SUCCESS || descriptor.is_null() {
        return Err(denied());
    }
    let descriptor = LocalMemory(descriptor);
    if !descriptor_matches(descriptor.0, expected.pointer()) {
        return Err(denied());
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Binding {
    device_id: String,
    approved_user: String,
    control_key: [u8; 65],
    local_off: bool,
    envelope: Envelope,
}

impl Binding {
    fn decode(bytes: &[u8]) -> io::Result<Self> {
        if bytes.len() as u64 > MAX_RECORD {
            return Err(invalid());
        }
        let value: Value = serde_json::from_slice(bytes).map_err(|_| invalid())?;
        let fields = object(
            &value,
            &[
                "version",
                "deviceId",
                "approvedUserSid",
                "controlKey",
                "localOff",
                "envelope",
            ],
        )
        .map_err(|_| invalid())?;
        if fields["version"] != 1 {
            return Err(invalid());
        }
        let user = fields["approvedUserSid"]
            .as_str()
            .filter(|user| {
                user.len() <= 184
                    && user.starts_with("S-1-")
                    && user[4..].bytes().all(|c| c.is_ascii_digit() || c == b'-')
            })
            .ok_or_else(invalid)?;
        let public_key = fields["controlKey"].as_str().ok_or_else(invalid)?;
        key(public_key).map_err(|_| invalid())?;
        let control_key = unb64(public_key, 87)
            .map_err(|_| invalid())?
            .try_into()
            .map_err(|_| invalid())?;
        Ok(Self {
            device_id: id(&fields["deviceId"]).map_err(|_| invalid())?,
            approved_user: user.to_owned(),
            control_key,
            local_off: fields["localOff"].as_bool().ok_or_else(invalid)?,
            envelope: Envelope::from_value(&fields["envelope"]).map_err(|_| invalid())?,
        })
    }

    fn encode(&self) -> io::Result<Vec<u8>> {
        let bytes = serde_json::to_vec(&json!({
            "version":1, "deviceId":self.device_id, "approvedUserSid":self.approved_user,
            "controlKey":b64(&self.control_key), "localOff":self.local_off, "envelope":self.envelope.to_value()
        })).map_err(io::Error::other)?;
        if bytes.len() as u64 > MAX_RECORD {
            return Err(invalid());
        }
        Ok(bytes)
    }
}

#[derive(Debug, PartialEq, Eq)]
struct PendingEnrollment {
    user: String,
    profile: String,
    device: String,
    agent_device: String,
}

impl PendingEnrollment {
    fn decode(bytes: &[u8]) -> io::Result<Self> {
        if bytes.len() as u64 > MAX_PREPARATION {
            return Err(invalid());
        }
        let value: Value = serde_json::from_slice(bytes).map_err(|_| invalid())?;
        let fields = object(
            &value,
            &[
                "version",
                "userSid",
                "profileId",
                "deviceId",
                "agentDeviceId",
            ],
        )
        .map_err(|_| invalid())?;
        if fields["version"] != 1 {
            return Err(invalid());
        }
        Ok(Self {
            user: fields["userSid"].as_str().ok_or_else(invalid)?.to_owned(),
            profile: id(&fields["profileId"]).map_err(|_| invalid())?,
            device: id(&fields["deviceId"]).map_err(|_| invalid())?,
            agent_device: id(&fields["agentDeviceId"]).map_err(|_| invalid())?,
        })
    }

    fn encode(&self) -> Vec<u8> {
        json!({
            "version":1, "userSid":self.user, "profileId":self.profile, "deviceId":self.device, "agentDeviceId":self.agent_device,
        }).to_string().into_bytes()
    }
}

struct BindingStore {
    directory: PathBuf,
    service_sid: ServiceSid,
    _directories: Vec<File>,
    _lock: File,
}

impl BindingStore {
    fn open(directory: PathBuf, service_sid: ServiceSid) -> io::Result<Self> {
        let directories = lock_plain_directory_chain(&directory)?;
        verify_policy(directories.last().ok_or_else(denied)?, &service_sid)?;
        let lock_path = directory.join("authority.lock");
        let lock = match Self::create_private(&lock_path, &service_sid) {
            Ok(lock) => lock,
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => OpenOptions::new()
                .read(true)
                .write(true)
                .share_mode(0)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                .open(&lock_path)?,
            Err(error) => return Err(error),
        };
        Self::check_private_file(&lock, &service_sid)?;
        Ok(Self {
            directory,
            service_sid,
            _directories: directories,
            _lock: lock,
        })
    }

    fn check_private_file(file: &File, sid: &ServiceSid) -> io::Result<()> {
        check_single_link_file(file)?;
        verify_policy(file, sid)
    }

    fn read_record(&self, name: &str, limit: u64) -> io::Result<Option<Vec<u8>>> {
        let file = match OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(self.directory.join(name))
        {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        Self::check_private_file(&file, &self.service_sid)?;
        let mut bytes = Vec::new();
        file.take(limit + 1).read_to_end(&mut bytes)?;
        Ok(Some(bytes))
    }

    fn load(&self) -> io::Result<Option<Binding>> {
        self.read_record(RECORD, MAX_RECORD)?
            .as_deref()
            .map(Binding::decode)
            .transpose()
    }

    fn prepare(
        &self,
        pending: &PendingEnrollment,
        require_empty_slot: impl FnOnce() -> Result<(), AccessError>,
        resume: impl FnOnce() -> Result<[u8; 65], AccessError>,
    ) -> Result<[u8; 65], AccessError> {
        require_no_impersonation()?;
        let rejected = || rejected("STORE_PREPARATION");
        match self
            .read_record(PENDING, MAX_PREPARATION)
            .map_err(|_| rejected())?
        {
            Some(bytes)
                if &PendingEnrollment::decode(&bytes).map_err(|_| rejected())? != pending =>
            {
                return Err(AccessError::WrongCommunity);
            }
            Some(_) => {}
            None => {
                require_empty_slot()?;
                self.write_record(PENDING, &pending.encode(), 0)
                    .map_err(|_| rejected())?;
            }
        }
        resume()
    }

    fn activate(
        &self,
        authority: &Authority,
        user: &str,
        plan: &AccessPlan,
        grant: &Envelope,
        now: u64,
        verify_key: impl FnOnce(&[u8; 65]) -> Result<(), AccessError>,
    ) -> Result<(), AccessError> {
        require_no_impersonation()?;
        let refuse = || rejected("STORE_ACTIVATION");
        let pending = self
            .read_record(PENDING, MAX_PREPARATION)
            .map_err(|_| refuse())?
            .ok_or_else(refuse)?;
        let pending = PendingEnrollment::decode(&pending).map_err(|_| refuse())?;
        let component = plan.component.as_ref().ok_or(AccessError::Malformed)?;
        if pending.user != user
            || pending.profile != authority.profile_id
            || pending.device != plan.device_id
            || pending.agent_device != component.agent_device_id
            || !plan
                .capabilities
                .iter()
                .any(|capability| capability == "agent.communicate")
        {
            return Err(AccessError::WrongCommunity);
        }
        let reply = Reply::verify(grant, authority, None, now)?;
        let approved = reply.authorization(authority, now)?;
        if !plan.matches(&approved) {
            return Err(AccessError::WrongCommunity);
        }
        if approved.issued_at > now || !approved.is_current(now) {
            return Err(AccessError::Expired);
        }
        let control_key = unb64(&component.control_key, 87)?
            .try_into()
            .map_err(|_| AccessError::Malformed)?;
        verify_key(&control_key)?;
        let binding = Binding {
            device_id: plan.device_id.clone(),
            approved_user: user.to_owned(),
            control_key,
            local_off: false,
            envelope: grant.clone(),
        };
        self.write_record(RECORD, &binding.encode().map_err(|_| refuse())?, 0)
            .map_err(|_| refuse())
    }

    fn replace(&mut self, expected: &Binding, binding: &Binding) -> io::Result<()> {
        require_no_impersonation().map_err(|_| denied())?;
        // A refresh neither creates a registration nor restores a disabled binding.
        if self.load()?.as_ref() != Some(expected)
            || expected.device_id != binding.device_id
            || expected.control_key != binding.control_key
            || expected.approved_user != binding.approved_user
            || (expected.local_off && !binding.local_off)
        {
            return Err(denied());
        }
        self.write_record(RECORD, &binding.encode()?, MOVEFILE_REPLACE_EXISTING)
    }

    fn write_record(&self, name: &str, bytes: &[u8], flags: u32) -> io::Result<()> {
        let staging = self
            .directory
            .join(format!("record-{}.tmp", crate::value::new_id()));
        let file = Self::create_private(&staging, &self.service_sid)?;
        let written = (|| {
            Self::check_private_file(&file, &self.service_sid)?;
            (&file).write_all(bytes)?;
            file.sync_all()?;
            drop(file);
            let result = unsafe {
                MoveFileExW(
                    wide_path(&staging).as_ptr(),
                    wide_path(&self.directory.join(name)).as_ptr(),
                    flags | MOVEFILE_WRITE_THROUGH,
                )
            };
            if result == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        })();
        if written.is_err() {
            let _ = fs::remove_file(&staging);
        }
        written
    }

    fn create_private(path: &Path, sid: &ServiceSid) -> io::Result<File> {
        let descriptor = KeyDescriptor::for_sid(sid.pointer()).map_err(|_| denied())?;
        let security = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor.memory.0,
            bInheritHandle: 0,
        };
        let handle = unsafe {
            CreateFileW(
                wide_path(path).as_ptr(),
                FILE_GENERIC_READ | FILE_GENERIC_WRITE,
                0,
                &security,
                CREATE_NEW,
                FILE_FLAG_OPEN_REPARSE_POINT,
                null_mut(),
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        Ok(unsafe { File::from_raw_handle(handle) })
    }
}

/// The service holds the protected directory and lock in both startup states.
pub struct AuthorityStartup(StartupState);

enum StartupState {
    Registered(RegisteredAuthority),
    Unregistered {
        store: BindingStore,
        authority: Authority,
        activated: bool,
    },
}

impl AuthorityStartup {
    pub fn open(authority: Authority, now: u64) -> Result<Self, AccessError> {
        let sid = ServiceSid::for_current_service()?;
        let directory = known_program_data()
            .map_err(|_| rejected("STORE_UNAVAILABLE"))?
            .join(DIRECTORY);
        let store =
            BindingStore::open(directory, sid).map_err(|_| rejected("STORE_UNAVAILABLE"))?;
        Self::from_store(store, authority, now)
    }

    fn from_store(
        store: BindingStore,
        authority: Authority,
        now: u64,
    ) -> Result<Self, AccessError> {
        let binding = store.load().map_err(|_| rejected("STORE_UNAVAILABLE"))?;
        match binding {
            Some(binding) => Ok(Self(StartupState::Registered(
                RegisteredAuthority::restore(store, binding, authority, now)?,
            ))),
            None => Ok(Self(StartupState::Unregistered {
                store,
                authority,
                activated: false,
            })),
        }
    }

    pub(super) fn approved_user_sid(&self) -> Option<&str> {
        match &self.0 {
            StartupState::Registered(registered) => Some(&registered.binding.approved_user),
            StartupState::Unregistered { .. } => None,
        }
    }

    pub fn needs_registered_listener(&self) -> bool {
        matches!(
            &self.0,
            StartupState::Unregistered {
                activated: true,
                ..
            }
        )
    }

    pub fn grant_service_process_identity_access(&self) -> io::Result<()> {
        super::identity::grant_registered_user_process_access(
            self.approved_user_sid().unwrap_or(super::INTERACTIVE_SID),
        )
    }

    pub(super) fn dispatch(
        &mut self,
        peer: &VerifiedAuthorityPeer<'_>,
        body: &[u8],
    ) -> Option<Vec<u8>> {
        match &mut self.0 {
            StartupState::Registered(registered) => registered.dispatch(peer, body),
            StartupState::Unregistered {
                store,
                authority,
                activated,
            } => unregistered_windows_frame(
                body,
                |profile, device, agent_device| {
                    if profile != authority.profile_id {
                        return Err(rejected("PROFILE_MISMATCH"));
                    }
                    let pending = PendingEnrollment {
                        user: peer.local_enrollment_user()?,
                        profile: profile.to_owned(),
                        device: device.to_owned(),
                        agent_device: agent_device.to_owned(),
                    };
                    store.prepare(
                        &pending,
                        || ServiceComponentKey::require_empty_enrollment_slot(profile),
                        || {
                            ServiceComponentKey::resume_pending_enrollment(profile)
                                .map(|key| key.public_key())
                        },
                    )
                },
                |plan, grant| {
                    let user = peer.local_enrollment_user()?;
                    let plan = AccessPlan::from_value(plan)?;
                    let grant = Envelope::from_value(grant)?;
                    store.activate(
                        authority,
                        &user,
                        &plan,
                        &grant,
                        crate::net::now_ms(),
                        |control_key| {
                            ServiceComponentKey::open(&authority.profile_id, control_key)
                                .map(|_| ())
                        },
                    )?;
                    *activated = true;
                    Ok(())
                },
            ),
        }
    }
}

/// Service-owned runtime binding recovered from the registered machine.
pub(super) struct RegisteredAuthority {
    state: ComponentAuthorityState,
    store: BindingStore,
    binding: Binding,
}

impl RegisteredAuthority {
    fn restore(
        store: BindingStore,
        binding: Binding,
        authority: Authority,
        now: u64,
    ) -> Result<Self, AccessError> {
        let state = ComponentAuthorityState::recover(
            authority,
            &binding.envelope,
            &binding.device_id,
            binding.control_key,
            binding.local_off,
            now,
        )?;
        Ok(Self {
            state,
            store,
            binding,
        })
    }

    pub fn dispatch(&mut self, peer: &VerifiedAuthorityPeer<'_>, body: &[u8]) -> Option<Vec<u8>> {
        self.state.dispatch_windows_frame(peer, body, |envelope| {
            let mut next = self.binding.clone();
            next.envelope = envelope.clone();
            self.store
                .replace(&self.binding, &next)
                .map_err(|_| rejected("STORE_WRITE"))?;
            self.binding = next;
            Ok(())
        })
    }

    pub fn disable(&mut self) -> Result<(), AccessError> {
        self.state.disable(|| {
            let mut next = self.binding.clone();
            next.local_off = true;
            self.store
                .replace(&self.binding, &next)
                .map_err(|_| rejected("STORE_WRITE"))?;
            self.binding = next;
            Ok(())
        })
    }
}

#[cfg(test)]
pub(super) fn authority_test_store(enrolled: bool) -> (impl Drop, AuthorityStartup) {
    tests::authority_fixture(enrolled)
}

#[cfg(test)]
mod tests {
    use super::super::{sid_text, ProcessToken};
    use super::*;
    use crate::component_proof::authority::tests::{
        native_test_activation, native_test_registration,
    };
    use windows_sys::Win32::Security::{
        CopySid, GetTokenInformation, TokenUser, SECURITY_MAX_SID_SIZE, TOKEN_QUERY, TOKEN_USER,
    };
    use windows_sys::Win32::Storage::FileSystem::CreateDirectoryW;
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    struct Scratch(PathBuf);
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn fixture() -> (Scratch, ServiceSid, Binding, Authority, u64) {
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
        let mut sid = ServiceSid([0; SECURITY_MAX_SID_SIZE as usize / 4]);
        assert_ne!(
            unsafe {
                CopySid(
                    SECURITY_MAX_SID_SIZE,
                    sid.0.as_mut_ptr().cast(),
                    (*user.as_ptr().cast::<TOKEN_USER>()).User.Sid,
                )
            },
            0
        );
        let (authority, envelope, device_id, control_key, now) = native_test_registration();
        let binding = Binding {
            device_id,
            approved_user: sid_text(sid.pointer()).unwrap(),
            control_key,
            local_off: false,
            envelope,
        };
        let directory = std::env::temp_dir().join(format!(
            "AgentsToZ-AuthorityStoreTest-{}",
            crate::value::new_id()
        ));
        let descriptor = KeyDescriptor::for_sid(sid.pointer()).unwrap();
        let attrs = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor.memory.0,
            bInheritHandle: 0,
        };
        assert_ne!(
            unsafe { CreateDirectoryW(wide_path(&directory).as_ptr(), &attrs) },
            0
        );
        (Scratch(directory), sid, binding, authority, now)
    }

    pub(super) fn authority_fixture(enrolled: bool) -> (impl Drop, AuthorityStartup) {
        let (scratch, account_sid, binding, authority, now) = fixture();
        if enrolled {
            let mut file =
                BindingStore::create_private(&scratch.0.join(RECORD), &account_sid).unwrap();
            file.write_all(&binding.encode().unwrap()).unwrap();
            file.sync_all().unwrap();
        }
        let store = BindingStore::open(scratch.0.clone(), account_sid).unwrap();
        (
            scratch,
            AuthorityStartup::from_store(store, authority, now).unwrap(),
        )
    }

    #[test]
    fn component_activation_installs_one_exact_issuer_approval_and_recovers_the_bound_user() {
        let (scratch, account_sid, binding, _, _) = fixture();
        let (authority, plan, grant, now) = native_test_activation();
        let user = &binding.approved_user;
        let component = plan.component.as_ref().unwrap();
        let open = || BindingStore::open(scratch.0.clone(), ServiceSid(account_sid.0)).unwrap();
        let store = open();
        assert!(store
            .activate(&authority, user, &plan, &grant, now, |_| unreachable!())
            .is_err());
        let pending = PendingEnrollment {
            user: user.clone(),
            profile: plan.profile_id.clone(),
            device: plan.device_id.clone(),
            agent_device: component.agent_device_id.clone(),
        };
        store
            .prepare(&pending, || Ok(()), || Ok(binding.control_key))
            .unwrap();
        assert_eq!(
            store.activate(
                &authority,
                "S-1-5-19",
                &plan,
                &grant,
                now,
                |_| unreachable!()
            ),
            Err(AccessError::WrongCommunity)
        );
        let mut other = plan.clone();
        other.name.push('x');
        assert_eq!(
            store.activate(&authority, user, &other, &grant, now, |_| unreachable!()),
            Err(AccessError::WrongCommunity)
        );
        assert_eq!(
            store.activate(&authority, user, &plan, &grant, now, |_| Err(
                AccessError::WrongCommunity
            )),
            Err(AccessError::WrongCommunity)
        );
        assert!(store.load().unwrap().is_none());
        store
            .activate(&authority, user, &plan, &grant, now, |key| {
                assert_eq!(b64(key), component.control_key);
                Ok(())
            })
            .unwrap();
        assert!(store
            .activate(&authority, user, &plan, &grant, now, |_| Ok(()))
            .is_err());
        let saved = store.load().unwrap().unwrap();
        assert_eq!(saved.envelope, grant);
        drop(store);
        let recovered = AuthorityStartup::from_store(open(), authority, now).unwrap();
        assert_eq!(recovered.approved_user_sid(), Some(user.as_str()));
    }

    #[test]
    fn component_preparation_resumes_only_for_the_same_approved_account_and_devices() {
        let (scratch, account_sid, binding, _, _) = fixture();
        let store = BindingStore::open(scratch.0.clone(), account_sid).unwrap();
        let mut pending = PendingEnrollment {
            user: binding.approved_user,
            profile: crate::value::new_id(),
            device: binding.device_id,
            agent_device: crate::value::new_id(),
        };
        let occupied = rejected("KEY_ALREADY_PRESENT");
        assert_eq!(
            store.prepare(&pending, || Err(occupied.clone()), || unreachable!()),
            Err(occupied)
        );
        assert!(store
            .read_record(PENDING, MAX_PREPARATION)
            .unwrap()
            .is_none());

        let interrupted = rejected("TEST_INTERRUPTED");
        assert_eq!(
            store.prepare(
                &pending,
                || Ok(()),
                || {
                    assert!(store
                        .read_record(PENDING, MAX_PREPARATION)
                        .unwrap()
                        .is_some());
                    Err(interrupted.clone())
                }
            ),
            Err(interrupted)
        );
        assert_eq!(
            store.prepare(&pending, || unreachable!(), || Ok(binding.control_key)),
            Ok(binding.control_key)
        );
        let original_user = std::mem::replace(&mut pending.user, "S-1-5-19".into());
        assert_eq!(
            store.prepare(&pending, || unreachable!(), || unreachable!()),
            Err(AccessError::WrongCommunity)
        );
        pending.user = original_user;
        let original_profile = std::mem::replace(&mut pending.profile, crate::value::new_id());
        assert_eq!(
            store.prepare(&pending, || unreachable!(), || unreachable!()),
            Err(AccessError::WrongCommunity)
        );
        pending.profile = original_profile;
        pending.agent_device = crate::value::new_id();
        assert_eq!(
            store.prepare(&pending, || unreachable!(), || unreachable!()),
            Err(AccessError::WrongCommunity)
        );
        assert!(
            store.load().unwrap().is_none(),
            "preparation grants no access"
        );
    }

    #[test]
    fn component_authority_only_bootstraps_an_empty_protected_store() {
        let (scratch, account_sid, binding, authority, now) = fixture();
        let open = || BindingStore::open(scratch.0.clone(), ServiceSid(account_sid.0)).unwrap();
        let waiting = AuthorityStartup::from_store(open(), authority.clone(), now).unwrap();
        assert!(waiting.approved_user_sid().is_none());
        assert!(BindingStore::open(scratch.0.clone(), ServiceSid(account_sid.0)).is_err());
        drop(waiting);

        let path = scratch.0.join(RECORD);
        let mut file = BindingStore::create_private(&path, &account_sid).unwrap();
        file.write_all(b"{}").unwrap();
        file.sync_all().unwrap();
        drop(file);
        assert!(AuthorityStartup::from_store(open(), authority.clone(), now).is_err());

        fs::remove_file(&path).unwrap();
        let mut file = BindingStore::create_private(&path, &account_sid).unwrap();
        file.write_all(&binding.encode().unwrap()).unwrap();
        file.sync_all().unwrap();
        drop(file);
        let registered = AuthorityStartup::from_store(open(), authority, now).unwrap();
        assert_eq!(
            registered.approved_user_sid(),
            Some(binding.approved_user.as_str())
        );
    }

    #[test]
    fn component_authority_store_recovers_a_durable_local_off_and_keeps_an_exclusive_owner() {
        let (scratch, account_sid, binding, authority, now) = fixture();
        let second = ServiceSid(account_sid.0);
        let store = BindingStore::open(scratch.0.clone(), account_sid).unwrap();
        assert!(BindingStore::open(scratch.0.clone(), ServiceSid(second.0)).is_err());
        assert!(store.load().unwrap().is_none());
        let mut file = BindingStore::create_private(&scratch.0.join(RECORD), &second).unwrap();
        file.write_all(&binding.encode().unwrap()).unwrap();
        file.sync_all().unwrap();
        drop(file);
        let mut registered =
            RegisteredAuthority::restore(store, binding.clone(), authority.clone(), now).unwrap();
        assert_eq!(registered.binding.approved_user, binding.approved_user);
        registered.disable().unwrap();
        assert!(registered.store.load().unwrap().unwrap().local_off);
        assert!(registered.store.replace(&binding, &binding).is_err());
        let registered_binding = registered.store.load().unwrap().unwrap();
        drop(registered);
        let fresh = BindingStore::open(scratch.0.clone(), second).unwrap();
        let recovered =
            RegisteredAuthority::restore(fresh, registered_binding, authority, now).unwrap();
        assert_eq!(recovered.state.context()["binding"]["localOff"], true);
    }

    #[test]
    fn component_authority_store_rejects_a_regular_process_and_a_linked_record() {
        let (scratch, account_sid, binding, authority, now) = fixture();
        assert!(AuthorityStartup::open(authority, now).is_err());
        let file_path = scratch.0.join(RECORD);
        let mut file = BindingStore::create_private(&file_path, &account_sid).unwrap();
        file.write_all(&binding.encode().unwrap()).unwrap();
        drop(file);
        fs::hard_link(&file_path, scratch.0.join("copy.json")).unwrap();
        let store = BindingStore::open(scratch.0.clone(), account_sid).unwrap();
        assert_eq!(
            store.load().unwrap_err().kind(),
            io::ErrorKind::PermissionDenied
        );
        let mut invalid = serde_json::to_value(json!({
            "version":1, "deviceId":binding.device_id, "approvedUserSid":"S-1-5-21-1-2-3-4",
            "controlKey":b64(&binding.control_key), "localOff":false,
            "envelope":binding.envelope.to_value()
        }))
        .unwrap();
        invalid["extra"] = json!(true);
        assert!(Binding::decode(&serde_json::to_vec(&invalid).unwrap()).is_err());
    }
}
