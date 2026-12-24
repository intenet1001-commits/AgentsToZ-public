//! Windows key broker: non-exportable P-256 keys in the TPM (Microsoft Platform Crypto Provider) and a
//! Windows Hello consent check before every owner-key signature. See DESIGN.md 「키 보관」:
//! unlike a Secure Enclave biometric ACL, the consent is the app's own requirement right before signing,
//! not an OS policy bound to the key. The private keys never leave the TPM and never reach JS.
//!
//! There is no software fallback: without a TPM this returns `Signer("TPM_UNAVAILABLE")`.

use std::ptr::{null, null_mut};

use windows_sys::Win32::Security::Cryptography::*;

use crate::access::{AccessError, Signer};
use crate::sha256;

mod component_key;
pub use component_key::record_authority_session_change;
pub use component_key::{grant_main_process_identity_access, prepare_authority_directory, AuthorityListener, AuthorityStartup, ServiceComponentKey, VerifiedAuthorityPeer, AUTHORITY_CLIENT_ACCESS, AUTHORITY_PIPE, AUTHORITY_REPLY_ACK, COMPONENT_AUTHORITY_SERVICE};

const NTE_BAD_KEYSET: i32 = 0x8009_0016_u32 as i32;

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(Some(0)).collect()
}

fn fail(code: i32) -> AccessError {
    AccessError::Signer(format!("NCRYPT_{:08X}", code as u32))
}

/// The three keys of a community desktop (`hostKey`, `biometricKey` = owner, `operationKey`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeyRole {
    Host,
    Owner,
    Operation,
}

impl KeyRole {
    fn name(self, scope: &str) -> String {
        let role = match self {
            KeyRole::Host => "host",
            KeyRole::Owner => "owner",
            KeyRole::Operation => "operation",
        };
        format!("AgentsToZ.ScreenCommunity.{scope}.{role}.v1")
    }
}

struct Provider(NCRYPT_PROV_HANDLE);
impl Provider {
    fn open() -> Result<Self, AccessError> {
        let mut handle: NCRYPT_PROV_HANDLE = 0;
        let status = unsafe { NCryptOpenStorageProvider(&mut handle, MS_PLATFORM_CRYPTO_PROVIDER, 0) };
        if status != 0 {
            return Err(AccessError::Signer("TPM_UNAVAILABLE".into()));
        }
        Ok(Provider(handle))
    }
}
impl Drop for Provider {
    fn drop(&mut self) {
        unsafe { NCryptFreeObject(self.0) };
    }
}

/// A persisted per-user TPM key. The handle is freed on drop; the key itself stays until `delete`.
pub struct TpmKey {
    handle: NCRYPT_KEY_HANDLE,
    public: [u8; 65],
}

// NCrypt key handles may be used from another thread; `TpmKey` is never shared without exclusive access.
unsafe impl Send for TpmKey {}

impl TpmKey {
    pub fn available() -> bool {
        Provider::open().is_ok()
    }

    /// Opens this role's key for `scope` (the community profile), creating it in the TPM the first time.
    pub fn open_or_create(role: KeyRole, scope: &str) -> Result<Self, AccessError> {
        Self::open_or_create_named(&role.name(scope))
    }

    /// Read an existing registration without provisioning a replacement key.
    pub fn open(role: KeyRole, scope: &str) -> Result<Self, AccessError> {
        Self::open_named(&role.name(scope), false)
    }

    pub fn open_or_create_named(name: &str) -> Result<Self, AccessError> {
        Self::open_named(name, true)
    }

    fn open_named(name: &str, allow_creation: bool) -> Result<Self, AccessError> {
        let provider = Provider::open()?;
        let name = wide(name);
        let mut handle: NCRYPT_KEY_HANDLE = 0;
        let mut status = unsafe { NCryptOpenKey(provider.0, &mut handle, name.as_ptr(), 0, NCRYPT_SILENT_FLAG) };
        if status == NTE_BAD_KEYSET && allow_creation {
            status = unsafe { NCryptCreatePersistedKey(provider.0, &mut handle, BCRYPT_ECDSA_P256_ALGORITHM, name.as_ptr(), 0, 0) };
            if status == 0 {
                status = unsafe { NCryptFinalizeKey(handle, NCRYPT_SILENT_FLAG) };
                if status != 0 {
                    unsafe { NCryptFreeObject(handle) };
                }
            }
        }
        if status != 0 {
            return Err(fail(status));
        }
        let mut key = TpmKey { handle, public: [0; 65] };
        key.public = key.export_public()?;
        Ok(key)
    }

    fn export_public(&self) -> Result<[u8; 65], AccessError> {
        let mut blob = [0u8; 8 + 64];
        let mut written = 0u32;
        let status = unsafe {
            NCryptExportKey(self.handle, 0, BCRYPT_ECCPUBLIC_BLOB, null(), blob.as_mut_ptr(), blob.len() as u32, &mut written, 0)
        };
        if status != 0 {
            return Err(fail(status));
        }
        let magic = u32::from_le_bytes(blob[0..4].try_into().unwrap());
        let size = u32::from_le_bytes(blob[4..8].try_into().unwrap());
        if written as usize != blob.len() || magic != BCRYPT_ECDSA_PUBLIC_P256_MAGIC || size != 32 {
            return Err(AccessError::Signer("TPM_KEY_SHAPE".into()));
        }
        let mut out = [0u8; 65];
        out[0] = 4;
        out[1..].copy_from_slice(&blob[8..]);
        Ok(out)
    }

    /// Removes the key from the TPM for good (a reset or a test).
    pub fn delete(self) -> Result<(), AccessError> {
        let handle = self.handle;
        std::mem::forget(self);
        let status = unsafe { NCryptDeleteKey(handle, 0) };
        if status != 0 {
            unsafe { NCryptFreeObject(handle) };
            return Err(fail(status));
        }
        Ok(())
    }
}

impl Drop for TpmKey {
    fn drop(&mut self) {
        unsafe { NCryptFreeObject(self.handle) };
    }
}

impl Signer for TpmKey {
    fn public_key(&self) -> [u8; 65] {
        self.public
    }
    /// SHA-256 ECDSA; NCrypt returns r‖s, the wire format.
    fn sign(&self, message: &[u8]) -> Result<[u8; 64], AccessError> {
        let hash = sha256(message);
        let mut signature = [0u8; 64];
        let mut written = 0u32;
        let status = unsafe {
            NCryptSignHash(self.handle, null_mut(), hash.as_ptr(), 32, signature.as_mut_ptr(), 64, &mut written, NCRYPT_SILENT_FLAG)
        };
        if status != 0 {
            return Err(fail(status));
        }
        if written != 64 {
            return Err(AccessError::Signer("TPM_SIGNATURE_SHAPE".into()));
        }
        Ok(signature)
    }
}

/// Windows Hello (`UserConsentVerifier`) for the window that asked. Blocks: call it off the UI thread.
pub mod hello {
    use windows::core::{factory, HSTRING};
    use windows_future::IAsyncOperation;
    use windows::Security::Credentials::UI::{UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::WinRT::IUserConsentVerifierInterop;

    use crate::access::AccessError;

    fn failed(e: windows::core::Error) -> AccessError {
        AccessError::Signer(format!("HELLO_{:08X}", e.code().0 as u32))
    }

    pub fn available() -> bool {
        UserConsentVerifier::CheckAvailabilityAsync()
            .and_then(|op| op.get())
            .map(|a| a == UserConsentVerifierAvailability::Available)
            .unwrap_or(false)
    }

    /// Shows the Windows Hello prompt over `window` with `message`; only `Verified` passes.
    pub fn require(window: isize, message: &str) -> Result<(), AccessError> {
        let interop = factory::<UserConsentVerifier, IUserConsentVerifierInterop>().map_err(failed)?;
        let operation: IAsyncOperation<UserConsentVerificationResult> =
            unsafe { interop.RequestVerificationForWindowAsync(HWND(window as _), &HSTRING::from(message)) }.map_err(failed)?;
        match operation.get().map_err(failed)? {
            UserConsentVerificationResult::Verified => Ok(()),
            UserConsentVerificationResult::Canceled => Err(AccessError::Signer("HELLO_CANCELED".into())),
            _ => Err(AccessError::Signer("HELLO_NOT_VERIFIED".into())),
        }
    }
}

/// The owner key: every signature first needs the person's Windows Hello confirmation for that action.
pub struct OwnerSigner {
    pub key: TpmKey,
    pub window: isize,
    pub message: String,
}

impl Signer for OwnerSigner {
    fn public_key(&self) -> [u8; 65] {
        self.key.public_key()
    }
    fn sign(&self, message: &[u8]) -> Result<[u8; 64], AccessError> {
        hello::require(self.window, &self.message)?;
        self.key.sign(message)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use p256::ecdsa::signature::Verifier;
    use p256::ecdsa::{Signature, VerifyingKey};

    /// A real TPM round trip on this PC; skipped where no TPM provider exists (CI runners).
    #[test]
    fn a_tpm_key_signs_what_p256_verifies_and_reopens_with_the_same_public_key() {
        if !TpmKey::available() {
            eprintln!("skipped: no Microsoft Platform Crypto Provider");
            return;
        }
        let name = format!("AgentsToZ.ScreenCommunity.test.{}", crate::value::new_id());
        assert!(TpmKey::open_named(&name, false).is_err());
        let key = TpmKey::open_or_create_named(&name).unwrap();
        let reopened = TpmKey::open_named(&name, false).unwrap();
        assert_eq!(reopened.public_key(), key.public_key());
        drop(reopened);
        let message = b"agentstoz.community-access.request/v2\0[2]";
        let signature = key.sign(message).unwrap();
        let verifying = VerifyingKey::from_sec1_bytes(&key.public_key()).unwrap();
        let result = verifying.verify(message, &Signature::from_slice(&signature).unwrap());
        key.delete().unwrap();
        result.unwrap();
    }

    /// Needs a person at the PC: `cargo test -- --ignored hello_prompt`.
    #[test]
    #[ignore]
    fn hello_prompt() {
        assert!(hello::available(), "Windows Hello is not set up");
        hello::require(0, "AgentsToZ 테스트: Windows Hello 확인").unwrap();
    }
}
