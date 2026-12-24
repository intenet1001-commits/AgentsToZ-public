//! TPM identity used by the dedicated Windows community authority service.
use std::ffi::c_void;

use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, LocalFree, ERROR_NO_TOKEN, GENERIC_ALL, HANDLE,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows_sys::Win32::Security::*;
use windows_sys::Win32::Storage::FileSystem::FILE_ALL_ACCESS;
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentThread, OpenProcessToken, OpenThreadToken,
};

use super::*;
use crate::access::Authority;
use crate::component_proof::{ComponentLease, ComponentSignRequest};

mod console;
pub use console::record_authority_session_change;
mod identity;
pub use identity::grant_main_process_identity_access;
mod provision;
pub use provision::prepare_authority_directory;
mod store;
pub use store::AuthorityStartup;
mod listener;
pub use listener::{
    AuthorityListener, AUTHORITY_CLIENT_ACCESS, AUTHORITY_PIPE, AUTHORITY_REPLY_ACK,
};
mod peer;
mod profile_acl;
pub use peer::VerifiedAuthorityPeer;

pub const COMPONENT_AUTHORITY_SERVICE: &str = "AgentsToZCommunityAuthority";
const INTERACTIVE_SID: &str = "S-1-5-4";
const DESCRIPTOR_INFO: u32 = OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION;
const MAX_DESCRIPTOR_BYTES: u32 = 4096;

fn rejected(reason: &str) -> AccessError {
    AccessError::Signer(format!("COMPONENT_TPM_{reason}"))
}

fn cng(status: i32) -> Result<(), AccessError> {
    if status == 0 {
        Ok(())
    } else {
        Err(fail(status))
    }
}

fn require_no_impersonation() -> Result<(), AccessError> {
    let mut token = null_mut();
    unsafe {
        if OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, 1, &mut token) != 0 {
            CloseHandle(token);
            return Err(rejected("SERVICE_IDENTITY"));
        }
        if GetLastError() != ERROR_NO_TOKEN {
            return Err(rejected("SERVICE_IDENTITY"));
        }
    }
    Ok(())
}

struct ServiceSid([u32; SECURITY_MAX_SID_SIZE as usize / 4]);

impl ServiceSid {
    fn pointer(&self) -> PSID {
        self.0.as_ptr().cast_mut().cast()
    }

    fn lookup() -> Result<Self, AccessError> {
        let mut sid = Self([0; SECURITY_MAX_SID_SIZE as usize / 4]);
        let mut sid_size = SECURITY_MAX_SID_SIZE;
        let mut domain = [0u16; 256];
        let mut domain_size = domain.len() as u32;
        let mut account_type = 0;
        let name = wide(&format!(r"NT SERVICE\{COMPONENT_AUTHORITY_SERVICE}"));
        unsafe {
            if LookupAccountNameW(
                null(),
                name.as_ptr(),
                sid.0.as_mut_ptr().cast(),
                &mut sid_size,
                domain.as_mut_ptr(),
                &mut domain_size,
                &mut account_type,
            ) == 0
                || IsValidSid(sid.pointer()) == 0
            {
                return Err(rejected("SERVICE_IDENTITY"));
            }
        }
        Ok(sid)
    }

    fn for_current_service() -> Result<Self, AccessError> {
        require_no_impersonation()?;
        let sid = Self::lookup()?;
        if !ProcessToken::matches_user(unsafe { GetCurrentProcess() }, sid.pointer()) {
            return Err(rejected("SERVICE_IDENTITY"));
        }
        Ok(sid)
    }
}

struct ProcessToken(HANDLE);

impl ProcessToken {
    fn matches_user(process: HANDLE, expected_sid: PSID) -> bool {
        let mut handle = null_mut();
        unsafe {
            if OpenProcessToken(process, TOKEN_QUERY, &mut handle) == 0 {
                return false;
            }
            let token = Self(handle);
            token.user_matches(expected_sid)
        }
    }
    fn user_matches(&self, expected_sid: PSID) -> bool {
        self.with_user_sid(|sid| unsafe { EqualSid(sid, expected_sid) != 0 }) == Some(true)
    }

    fn with_user_sid<T>(&self, read: impl FnOnce(PSID) -> T) -> Option<T> {
        let mut user = [0usize; 32];
        let mut used = 0;
        // The SID pointer is valid only while this aligned TOKEN_USER buffer is live.
        unsafe {
            if GetTokenInformation(
                self.0,
                TokenUser,
                user.as_mut_ptr().cast(),
                std::mem::size_of_val(&user) as u32,
                &mut used,
            ) == 0
                || used < std::mem::size_of::<TOKEN_USER>() as u32
            {
                return None;
            }
            Some(read((*user.as_ptr().cast::<TOKEN_USER>()).User.Sid))
        }
    }
}

impl Drop for ProcessToken {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}

struct LocalMemory(*mut c_void);

impl Drop for LocalMemory {
    fn drop(&mut self) {
        unsafe { LocalFree(self.0) };
    }
}

struct KeyDescriptor {
    memory: LocalMemory,
    size: u32,
}

impl KeyDescriptor {
    fn parse(sddl: &str) -> Result<Self, AccessError> {
        let mut descriptor = null_mut();
        let mut size = 0;
        if unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                wide(sddl).as_ptr(),
                SDDL_REVISION_1,
                &mut descriptor,
                &mut size,
            )
        } == 0
        {
            return Err(rejected("DESCRIPTOR"));
        }
        Ok(Self {
            memory: LocalMemory(descriptor),
            size,
        })
    }

    fn for_sid(sid: PSID) -> Result<Self, AccessError> {
        let text = sid_text(sid)?;
        Self::parse(&format!("O:{text}D:P(A;;GA;;;{text})"))
    }
}

fn sid_text(sid: PSID) -> Result<String, AccessError> {
    let mut string = null_mut();
    if unsafe { ConvertSidToStringSidW(sid, &mut string) } == 0 {
        return Err(rejected("DESCRIPTOR"));
    }
    let memory = LocalMemory(string.cast());
    unsafe { windows::core::PCWSTR(memory.0.cast()).to_string() }
        .map_err(|_| rejected("DESCRIPTOR"))
}

// Only operating-system-produced, self-relative security descriptors reach this function.
fn descriptor_matches(descriptor: PSECURITY_DESCRIPTOR, sid: PSID) -> bool {
    let mut control = 0;
    let mut revision = 0;
    let mut owner = null_mut();
    let mut owner_defaulted = 0;
    let mut present = 0;
    let mut dacl_defaulted = 0;
    let mut acl = null_mut();
    let mut ace = null_mut();
    unsafe {
        if IsValidSecurityDescriptor(descriptor) == 0
            || GetSecurityDescriptorControl(descriptor, &mut control, &mut revision) == 0
            || control & SE_DACL_PROTECTED == 0
            || GetSecurityDescriptorOwner(descriptor, &mut owner, &mut owner_defaulted) == 0
            || owner_defaulted != 0
            || owner.is_null()
            || EqualSid(owner, sid) == 0
            || GetSecurityDescriptorDacl(descriptor, &mut present, &mut acl, &mut dacl_defaulted)
                == 0
            || dacl_defaulted != 0
            || present == 0
            || acl.is_null()
            || (*acl).AceCount != 1
            || GetAce(acl, 0, &mut ace) == 0
        {
            return false;
        }
        let header = &*ace.cast::<ACE_HEADER>();
        // ACCESS_ALLOWED_ACE_TYPE is zero in the Windows ACL format.
        if header.AceType != 0 || header.AceFlags != 0 {
            return false;
        }
        let allowed = &*ace.cast::<ACCESS_ALLOWED_ACE>();
        let trustee = std::ptr::addr_of!(allowed.SidStart).cast_mut().cast();
        matches!(allowed.Mask, GENERIC_ALL | FILE_ALL_ACCESS) && EqualSid(trustee, sid) != 0
    }
}

fn key_name(profile_id: &str) -> Result<Vec<u16>, AccessError> {
    if !crate::value::is_id(profile_id) {
        return Err(AccessError::Malformed);
    }
    Ok(wide(&format!(
        "AgentsToZ.Community.Control.{profile_id}.v1"
    )))
}

fn dword_property(
    handle: NCRYPT_HANDLE,
    property: windows_sys::core::PCWSTR,
) -> Result<u32, AccessError> {
    let mut bytes = [0u8; 4];
    let mut used = 0;
    cng(unsafe {
        NCryptGetProperty(
            handle,
            property,
            bytes.as_mut_ptr(),
            4,
            &mut used,
            NCRYPT_SILENT_FLAG,
        )
    })?;
    if used != 4 {
        return Err(rejected("PROPERTY_SHAPE"));
    }
    Ok(u32::from_le_bytes(bytes))
}

#[derive(Clone, Copy)]
enum KeyScope {
    ServiceProfile,
    LegacyMachine,
}

impl KeyScope {
    fn flags(self) -> u32 {
        NCRYPT_SILENT_FLAG
            | match self {
                Self::ServiceProfile => 0,
                Self::LegacyMachine => NCRYPT_MACHINE_KEY_FLAG,
            }
    }
}

/// A TPM key used only under the dedicated service account.
pub struct ServiceComponentKey(TpmKey);

impl ServiceComponentKey {
    /// Opens a registered key only when it still matches the enrolled public key.
    pub fn open(profile_id: &str, enrolled_public_key: &[u8; 65]) -> Result<Self, AccessError> {
        let sid = ServiceSid::for_current_service()?;
        let provider = Self::provider()?;
        let key = Self::open_existing(&provider, &key_name(profile_id)?)?
            .ok_or_else(|| fail(NTE_BAD_KEYSET))?;
        let key = Self::verify(key, &sid)?;
        if &key.public_key() != enrolled_public_key {
            return Err(rejected("KEY_CHANGED"));
        }
        Ok(key)
    }

    /// Creates a new enrollment slot after the service has validated the person's approval.
    /// An occupied slot is never overwritten or adopted.
    pub fn provision_enrollment(profile_id: &str) -> Result<Self, AccessError> {
        let sid = ServiceSid::for_current_service()?;
        let name = key_name(profile_id)?;
        let provider = Self::provider()?;
        Self::require_empty_slot(&provider, &name)?;
        Self::provision_new(&provider, &name, &sid, KeyScope::ServiceProfile)
    }

    // An empty slot must be observed before a protected pending record is created.
    fn require_empty_enrollment_slot(profile_id: &str) -> Result<(), AccessError> {
        ServiceSid::for_current_service()?;
        Self::require_empty_slot(&Self::provider()?, &key_name(profile_id)?)
    }

    fn require_empty_slot(provider: &Provider, name: &[u16]) -> Result<(), AccessError> {
        if Self::open_existing(provider, name)?.is_some() {
            return Err(rejected("KEY_ALREADY_PRESENT"));
        }
        Ok(())
    }

    fn resume_pending_enrollment(profile_id: &str) -> Result<Self, AccessError> {
        let sid = ServiceSid::for_current_service()?;
        let provider = Self::provider()?;
        let name = key_name(profile_id)?;
        Self::recover_pending_key(&provider, &name, &sid)
    }

    fn recover_pending_key(
        provider: &Provider,
        name: &[u16],
        sid: &ServiceSid,
    ) -> Result<Self, AccessError> {
        if let Some(existing) = Self::open_existing(provider, name)? {
            return Self::verify(existing, sid);
        }
        Self::provision_new(provider, name, sid, KeyScope::ServiceProfile)
    }

    fn provider() -> Result<Provider, AccessError> {
        let provider = Provider::open()?;
        if dword_property(provider.0, NCRYPT_IMPL_TYPE_PROPERTY)? & NCRYPT_IMPL_HARDWARE_FLAG == 0
            || dword_property(provider.0, NCRYPT_SECURITY_DESCR_SUPPORT_PROPERTY)? != 1
        {
            return Err(rejected("PROVIDER_POLICY"));
        }
        Ok(provider)
    }

    fn provision_new(
        provider: &Provider,
        name: &[u16],
        sid: &ServiceSid,
        scope: KeyScope,
    ) -> Result<Self, AccessError> {
        let descriptor = KeyDescriptor::for_sid(sid.pointer())?;
        let mut handle = 0;
        cng(unsafe {
            NCryptCreatePersistedKey(
                provider.0,
                &mut handle,
                BCRYPT_ECDSA_P256_ALGORITHM,
                name.as_ptr(),
                0,
                scope.flags(),
            )
        })?;
        let creating = TpmKey {
            handle,
            public: [0; 65],
        };
        cng(unsafe {
            NCryptSetProperty(
                handle,
                NCRYPT_KEY_USAGE_PROPERTY,
                NCRYPT_ALLOW_SIGNING_FLAG.to_le_bytes().as_ptr(),
                4,
                NCRYPT_PERSIST_FLAG | NCRYPT_SILENT_FLAG,
            )
        })?;
        cng(unsafe {
            NCryptSetProperty(
                handle,
                NCRYPT_EXPORT_POLICY_PROPERTY,
                0u32.to_le_bytes().as_ptr(),
                4,
                NCRYPT_PERSIST_FLAG | NCRYPT_SILENT_FLAG,
            )
        })?;
        cng(unsafe {
            NCryptSetProperty(
                handle,
                NCRYPT_SECURITY_DESCR_PROPERTY,
                descriptor.memory.0.cast(),
                descriptor.size,
                DESCRIPTOR_INFO | NCRYPT_PERSIST_FLAG | NCRYPT_SILENT_FLAG,
            )
        })?;
        cng(unsafe { NCryptFinalizeKey(handle, NCRYPT_SILENT_FLAG) })?;
        let created_public = creating
            .export_public()
            .map_err(|_| rejected("ROLLBACK_FAILED"))?;
        let sealed = match scope {
            KeyScope::ServiceProfile => profile_acl::protect(&creating, sid, &descriptor),
            KeyScope::LegacyMachine => Ok(()),
        };
        drop(creating);
        let reopened = sealed.and_then(|()| {
            Self::open_in_scope(provider, name, scope)
                .and_then(|key| Self::verify(key.ok_or_else(|| fail(NTE_BAD_KEYSET))?, sid))
        });
        let error = match reopened {
            Ok(reopened) if reopened.public_key() == created_public => return Ok(reopened),
            Ok(_) => return Err(rejected("KEY_CHANGED")),
            Err(error) => error,
        };
        let rollback = Self::open_in_scope(provider, name, scope)
            .map_err(|_| rejected("ROLLBACK_FAILED"))?
            .ok_or_else(|| rejected("ROLLBACK_FAILED"))?;
        if rollback
            .export_public()
            .map_err(|_| rejected("ROLLBACK_FAILED"))?
            != created_public
        {
            return Err(rejected("KEY_CHANGED"));
        }
        rollback.delete().map_err(|_| rejected("ROLLBACK_FAILED"))?;
        Err(error)
    }

    fn open_in_scope(
        provider: &Provider,
        name: &[u16],
        scope: KeyScope,
    ) -> Result<Option<TpmKey>, AccessError> {
        let mut handle = 0;
        let status =
            unsafe { NCryptOpenKey(provider.0, &mut handle, name.as_ptr(), 0, scope.flags()) };
        if status == NTE_BAD_KEYSET {
            return Ok(None);
        }
        cng(status)?;
        Ok(Some(TpmKey {
            handle,
            public: [0; 65],
        }))
    }

    fn open_existing(provider: &Provider, name: &[u16]) -> Result<Option<TpmKey>, AccessError> {
        // A legacy registration may still be machine-scoped. Inaccessible keys are never empty slots.
        let profile = Self::open_in_scope(provider, name, KeyScope::ServiceProfile)?;
        let machine = Self::open_in_scope(provider, name, KeyScope::LegacyMachine)?;
        if profile.is_some() && machine.is_some() {
            return Err(rejected("KEY_ALREADY_PRESENT"));
        }
        Ok(profile.or(machine))
    }

    fn verify(mut key: TpmKey, sid: &ServiceSid) -> Result<Self, AccessError> {
        let handle = key.handle;
        if dword_property(handle, NCRYPT_EXPORT_POLICY_PROPERTY)? != 0
            || dword_property(handle, NCRYPT_KEY_USAGE_PROPERTY)? != NCRYPT_ALLOW_SIGNING_FLAG
        {
            return Err(rejected("KEY_POLICY"));
        }
        let mut descriptor = [0usize; MAX_DESCRIPTOR_BYTES as usize / std::mem::size_of::<usize>()];
        let mut used = 0;
        cng(unsafe {
            NCryptGetProperty(
                handle,
                NCRYPT_SECURITY_DESCR_PROPERTY,
                descriptor.as_mut_ptr().cast(),
                MAX_DESCRIPTOR_BYTES,
                &mut used,
                DESCRIPTOR_INFO | NCRYPT_SILENT_FLAG,
            )
        })?;
        if used < std::mem::size_of::<SECURITY_DESCRIPTOR_RELATIVE>() as u32
            || used > MAX_DESCRIPTOR_BYTES
            || !descriptor_matches(descriptor.as_mut_ptr().cast(), sid.pointer())
        {
            return Err(rejected("DESCRIPTOR"));
        }
        key.public = key.export_public()?;
        Ok(Self(key))
    }

    pub fn public_key(&self) -> [u8; 65] {
        self.0.public_key()
    }

    /// The service supplies the authenticated main application on its local pipe.
    /// Only a typed, locally admitted request from the unlocked console can reach the TPM.
    pub fn sign_component(
        &self,
        request: &ComponentSignRequest<'_>,
        authenticated_peer: &VerifiedAuthorityPeer<'_>,
        authority: &Authority,
        lease: &ComponentLease,
        now: u64,
    ) -> Result<serde_json::Value, AccessError> {
        require_no_impersonation()?;
        authenticated_peer.require_console()?;
        let proof = request.sign(authority, lease, &self.0, now)?;
        authenticated_peer.require_console()?;
        Ok(proof)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Descriptor(PSECURITY_DESCRIPTOR);

    impl Descriptor {
        fn parse(sddl: &str) -> Self {
            let mut descriptor = null_mut();
            let mut size = 0;
            assert_ne!(
                unsafe {
                    ConvertStringSecurityDescriptorToSecurityDescriptorW(
                        wide(sddl).as_ptr(),
                        SDDL_REVISION_1,
                        &mut descriptor,
                        &mut size,
                    )
                },
                0,
                "{sddl}"
            );
            Self(descriptor)
        }
    }

    impl Drop for Descriptor {
        fn drop(&mut self) {
            unsafe { LocalFree(self.0) };
        }
    }

    #[test]
    fn ordinary_process_cannot_open_or_provision_a_component_key() {
        let id = crate::value::new_id();
        assert!(matches!(ServiceComponentKey::open(&id, &[0; 65]),
            Err(AccessError::Signer(code)) if code == "COMPONENT_TPM_SERVICE_IDENTITY"));
        assert!(matches!(ServiceComponentKey::provision_enrollment(&id),
            Err(AccessError::Signer(code)) if code == "COMPONENT_TPM_SERVICE_IDENTITY"));
    }

    #[test]
    fn component_key_rejects_thread_impersonation() {
        std::thread::spawn(|| {
            assert!(require_no_impersonation().is_ok());
            assert_ne!(unsafe { ImpersonateSelf(SecurityImpersonation) }, 0);
            let rejected = require_no_impersonation();
            assert_ne!(unsafe { RevertToSelf() }, 0);
            assert!(matches!(rejected,
                Err(AccessError::Signer(code)) if code == "COMPONENT_TPM_SERVICE_IDENTITY"));
            assert!(require_no_impersonation().is_ok());
        })
        .join()
        .unwrap();
    }

    // Read the fixture process's SID without bypassing the service check in the public API.
    fn fixture_sid() -> ServiceSid {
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
        sid
    }

    fn fixture_key_name() -> Vec<u16> {
        wide(&format!(
            "AgentsToZ.Community.Control.test.native.{}",
            crate::value::new_id()
        ))
    }

    fn assert_tpm_round_trip(
        provider: &Provider,
        name: &[u16],
        sid: &ServiceSid,
        key: ServiceComponentKey,
        scope: KeyScope,
    ) {
        let public = key.public_key();
        let message = b"isolated component TPM round trip";
        let signed = key.0.sign(message);
        let duplicate = ServiceComponentKey::require_empty_slot(provider, name);
        let reopened = ServiceComponentKey::recover_pending_key(provider, name, sid)
            .map(|reopened| reopened.public_key());
        let in_scope = ServiceComponentKey::open_in_scope(provider, name, scope)
            .and_then(|key| key.ok_or_else(|| fail(NTE_BAD_KEYSET)))
            .and_then(|key| key.export_public());
        key.0.delete().unwrap();
        assert!(matches!(
            duplicate,
            Err(AccessError::Signer(code)) if code == "COMPONENT_TPM_KEY_ALREADY_PRESENT"
        ));
        assert_eq!(reopened.unwrap(), public);
        assert_eq!(in_scope.unwrap(), public);
        assert!(ServiceComponentKey::open_existing(provider, name)
            .unwrap()
            .is_none());
        use p256::ecdsa::{signature::Verifier, Signature, VerifyingKey};
        VerifyingKey::from_sec1_bytes(&public)
            .unwrap()
            .verify(message, &Signature::from_slice(&signed.unwrap()).unwrap())
            .unwrap();
    }

    #[test]
    #[ignore = "requires a physical TPM and permission to make a scratch machine key"]
    fn component_key_protected_machine_tpm_round_trip() {
        let provider = ServiceComponentKey::provider().unwrap();
        let name = fixture_key_name();
        let sid = fixture_sid();
        let scope = KeyScope::LegacyMachine;
        let key = ServiceComponentKey::provision_new(&provider, &name, &sid, scope).unwrap();
        assert_tpm_round_trip(&provider, &name, &sid, key, scope);
    }

    #[test]
    #[ignore = "requires a physical TPM and a dedicated Windows virtual service account"]
    fn component_key_protected_service_profile_tpm_round_trip() {
        let provider = ServiceComponentKey::provider().unwrap();
        let name = fixture_key_name();
        let sid = fixture_sid();
        assert!(sid_text(sid.pointer()).unwrap().starts_with("S-1-5-80-"));
        let key = ServiceComponentKey::recover_pending_key(&provider, &name, &sid).unwrap();
        assert_tpm_round_trip(&provider, &name, &sid, key, KeyScope::ServiceProfile);
    }

    #[test]
    #[ignore = "requires a physical TPM and permission to create scratch keys in both scopes"]
    fn component_key_rejects_two_scopes_for_one_slot() {
        let provider = ServiceComponentKey::provider().unwrap();
        let name = fixture_key_name();
        let sid = fixture_sid();
        let machine =
            ServiceComponentKey::provision_new(&provider, &name, &sid, KeyScope::LegacyMachine)
                .unwrap();
        let profile =
            ServiceComponentKey::provision_new(&provider, &name, &sid, KeyScope::ServiceProfile);
        match profile {
            Ok(profile) => {
                let ambiguous = ServiceComponentKey::open_existing(&provider, &name);
                let profile_removed = profile.0.delete();
                let machine_removed = machine.0.delete();
                profile_removed.unwrap();
                machine_removed.unwrap();
                assert!(matches!(
                    ambiguous,
                    Err(AccessError::Signer(code)) if code == "COMPONENT_TPM_KEY_ALREADY_PRESENT"
                ));
            }
            Err(error) => {
                machine.0.delete().unwrap();
                panic!("scratch profile key creation failed: {error:?}");
            }
        }
        assert!(ServiceComponentKey::open_existing(&provider, &name)
            .unwrap()
            .is_none());
    }

    #[test]
    fn component_key_acl_requires_the_service_as_owner_and_only_explicit_trustee() {
        let owner = Descriptor::parse("O:SY");
        let mut sid = null_mut();
        let mut defaulted = 0;
        assert_ne!(
            unsafe { GetSecurityDescriptorOwner(owner.0, &mut sid, &mut defaulted) },
            0
        );
        let expected = Descriptor::parse("O:SYD:P(A;;GA;;;SY)");
        assert!(descriptor_matches(expected.0, sid));
        let mapped = Descriptor::parse("O:SYD:P(A;;FA;;;SY)");
        assert!(descriptor_matches(mapped.0, sid));
        for sddl in [
            "O:BAD:P(A;;GA;;;SY)",
            "O:SYD:P(A;;GA;;;BA)",
            "O:SYD:P(A;;GA;;;SY)(A;;GA;;;BA)",
            "O:SYD:(A;;GA;;;SY)",
            "O:SYD:P(A;ID;GA;;;SY)",
            "O:SYD:P(D;;GA;;;SY)",
            "O:SYD:NO_ACCESS_CONTROL",
            "O:SY",
        ] {
            let candidate = Descriptor::parse(sddl);
            assert!(!descriptor_matches(candidate.0, sid), "{sddl}");
        }
    }
}
