//! Prepare the dedicated service's private directory from the elevated installer.
use std::io;
use std::marker::PhantomData;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::ptr::{null, null_mut};
use std::rc::Rc;

use windows_sys::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS, ERROR_SUCCESS};
use windows_sys::Win32::Security::{
    AdjustTokenPrivileges, ImpersonateSelf, LookupPrivilegeValueW, RevertToSelf,
    SecurityImpersonation, LUID_AND_ATTRIBUTES, SECURITY_ATTRIBUTES, SE_BACKUP_NAME,
    SE_PRIVILEGE_ENABLED, SE_RESTORE_NAME, TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY,
};
use windows_sys::Win32::Storage::FileSystem::{CreateDirectoryW, RemoveDirectoryW};
use windows_sys::Win32::System::Threading::{GetCurrentThread, OpenThreadToken};

use super::store::{known_program_data, open_plain_directory, verify_policy, DIRECTORY};
use super::{require_no_impersonation, KeyDescriptor, ProcessToken, ServiceSid};

/// The installer invokes this only after authenticating the signed machine installation and
/// obtaining the exact SCM registration. It leaves an existing directory and all files intact.
pub fn prepare_authority_directory() -> io::Result<()> {
    let base = known_program_data()?;
    let sid = ServiceSid::lookup().map_err(|_| io::ErrorKind::PermissionDenied)?;
    provision(&base, DIRECTORY, &sid)
}

struct InstallerPrivileges(PhantomData<Rc<()>>);

impl InstallerPrivileges {
    fn enter() -> io::Result<Self> {
        require_no_impersonation().map_err(|_| io::ErrorKind::PermissionDenied)?;
        if unsafe { ImpersonateSelf(SecurityImpersonation) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let scope = Self(PhantomData);
        let mut token = null_mut();
        if unsafe {
            OpenThreadToken(
                GetCurrentThread(),
                TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY,
                1,
                &mut token,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        let token = ProcessToken(token);
        for name in [SE_BACKUP_NAME, SE_RESTORE_NAME] {
            let mut privilege = LUID_AND_ATTRIBUTES::default();
            if unsafe { LookupPrivilegeValueW(null(), name, &mut privilege.Luid) } == 0 {
                return Err(io::Error::last_os_error());
            }
            privilege.Attributes = SE_PRIVILEGE_ENABLED;
            let next = TOKEN_PRIVILEGES {
                PrivilegeCount: 1,
                Privileges: [privilege],
            };
            let adjusted =
                unsafe { AdjustTokenPrivileges(token.0, 0, &next, 0, null_mut(), null_mut()) };
            let status = unsafe { GetLastError() };
            if adjusted == 0 || status != ERROR_SUCCESS {
                return Err(io::Error::from_raw_os_error(status as i32));
            }
        }
        Ok(scope)
    }
}

impl Drop for InstallerPrivileges {
    fn drop(&mut self) {
        if unsafe { RevertToSelf() } == 0 {
            // A continuing thread with its temporary backup/restore token is unsafe.
            std::process::abort();
        }
    }
}

fn provision(base: &Path, name: &str, service: &ServiceSid) -> io::Result<()> {
    let _scope = InstallerPrivileges::enter()?;
    let _parent = open_plain_directory(base)?;
    let path = base.join(name);
    let path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let descriptor =
        KeyDescriptor::for_sid(service.pointer()).map_err(|_| io::ErrorKind::PermissionDenied)?;
    let attributes = SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: descriptor.memory.0,
        bInheritHandle: 0,
    };

    let created = unsafe { CreateDirectoryW(path.as_ptr(), &attributes) } != 0;
    if !created && unsafe { GetLastError() } != ERROR_ALREADY_EXISTS {
        return Err(io::Error::last_os_error());
    }
    let checked = open_plain_directory(&base.join(name))
        .and_then(|directory| verify_policy(&directory, service));
    if checked.is_err() && created {
        // Only our new, empty directory is eligible for rollback. Existing contents are never touched.
        unsafe { RemoveDirectoryW(path.as_ptr()) };
    }
    checked
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use windows_sys::Win32::Security::Authorization::ConvertStringSidToSidW;
    use windows_sys::Win32::Security::{CopySid, SECURITY_MAX_SID_SIZE};

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "AgentsToZ-AuthorityProvision-{}",
                crate::value::new_id()
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir(self.0.join("owned"));
            let _ = fs::remove_dir(self.0.join("foreign"));
            let _ = fs::remove_dir(&self.0);
        }
    }

    #[test]
    #[ignore = "requires an elevated Windows token with Backup and Restore privileges"]
    fn component_authority_provision_keeps_exact_service_acl_and_rejects_foreign_directory() {
        let scratch = Fixture::new();
        // Use LocalService as a stand-in for a different service account. No service is registered.
        let mut local_service = null_mut();
        assert_ne!(
            unsafe {
                ConvertStringSidToSidW(super::super::wide("S-1-5-19").as_ptr(), &mut local_service)
            },
            0
        );
        let local_service = super::super::LocalMemory(local_service);
        let mut sid = ServiceSid([0; SECURITY_MAX_SID_SIZE as usize / 4]);
        assert_ne!(
            unsafe {
                CopySid(
                    SECURITY_MAX_SID_SIZE,
                    sid.0.as_mut_ptr().cast(),
                    local_service.0,
                )
            },
            0
        );
        provision(&scratch.0, "owned", &sid).unwrap();
        require_no_impersonation().unwrap();
        provision(&scratch.0, "owned", &sid).unwrap();
        require_no_impersonation().unwrap();

        fs::create_dir(scratch.0.join("foreign")).unwrap();
        assert_eq!(
            provision(&scratch.0, "foreign", &sid).unwrap_err().kind(),
            io::ErrorKind::PermissionDenied
        );
        require_no_impersonation().unwrap();
        assert!(scratch.0.join("foreign").is_dir());
        assert!(fs::remove_dir(scratch.0.join("owned")).is_ok());
    }
}
