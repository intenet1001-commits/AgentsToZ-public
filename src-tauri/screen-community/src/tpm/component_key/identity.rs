//! Cross-account identity for the signed Main and the dedicated authority process.
use std::io;
use std::mem::size_of;
use std::os::windows::io::{AsRawHandle, BorrowedHandle};
use std::ptr::null_mut;

use windows_sys::Win32::Foundation::ERROR_SUCCESS;
use windows_sys::Win32::Security::Authorization::{
    BuildTrusteeWithSidW, ConvertStringSidToSidW, GetSecurityInfo, SetEntriesInAclW,
    SetSecurityInfo, EXPLICIT_ACCESS_W, GRANT_ACCESS, SE_KERNEL_OBJECT,
};
use windows_sys::Win32::Security::{
    GetTokenInformation, RevertToSelf, SecurityIdentification, TokenImpersonationLevel,
    TokenSessionId, DACL_SECURITY_INFORMATION, PSID, TOKEN_QUERY,
};
use windows_sys::Win32::Storage::FileSystem::SYNCHRONIZE;
use windows_sys::Win32::System::Pipes::ImpersonateNamedPipeClient;
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentThread, OpenThreadToken, PROCESS_QUERY_INFORMATION,
    PROCESS_QUERY_LIMITED_INFORMATION,
};

use super::{
    rejected, require_no_impersonation, wide, AccessError, LocalMemory, ProcessToken, ServiceSid,
};

pub fn grant_main_process_identity_access() -> io::Result<()> {
    let service = ServiceSid::lookup().map_err(|_| io::ErrorKind::PermissionDenied)?;
    grant_own_process_query(service.pointer(), PROCESS_QUERY_INFORMATION | SYNCHRONIZE)
}

pub(super) fn grant_registered_user_process_access(user: &str) -> io::Result<()> {
    let mut sid = null_mut();
    if unsafe { ConvertStringSidToSidW(wide(user).as_ptr(), &mut sid) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let sid = LocalMemory(sid);
    // Windows denies full process queries from the lower-integrity desktop to the service.
    grant_own_process_query(sid.0, PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE)
}

fn grant_own_process_query(sid: PSID, access: u32) -> io::Result<()> {
    require_no_impersonation().map_err(|_| io::ErrorKind::PermissionDenied)?;
    let process = unsafe { GetCurrentProcess() };
    let mut dacl = null_mut();
    let mut descriptor = null_mut();
    let status = unsafe {
        GetSecurityInfo(
            process,
            SE_KERNEL_OBJECT,
            DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            &mut dacl,
            null_mut(),
            &mut descriptor,
        )
    };
    let _descriptor = LocalMemory(descriptor);
    if status != ERROR_SUCCESS || dacl.is_null() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let mut rule = EXPLICIT_ACCESS_W {
        grfAccessPermissions: access,
        grfAccessMode: GRANT_ACCESS,
        ..Default::default()
    };
    unsafe { BuildTrusteeWithSidW(&mut rule.Trustee, sid) };
    let mut amended = null_mut();
    let status = unsafe { SetEntriesInAclW(1, &rule, dacl, &mut amended) };
    let _amended = LocalMemory(amended.cast());
    if status != ERROR_SUCCESS {
        return Err(io::Error::from_raw_os_error(status as i32));
    }
    let status = unsafe {
        SetSecurityInfo(
            process,
            SE_KERNEL_OBJECT,
            DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            amended,
            null_mut(),
        )
    };
    if status != ERROR_SUCCESS {
        return Err(io::Error::from_raw_os_error(status as i32));
    }
    Ok(())
}

// The last message was read on the authenticated pipe. The temporary token is only
// opened for identification-level queries and removed before request dispatch.
pub(super) fn verify_pipe_user(
    pipe: BorrowedHandle<'_>,
    sid: Option<PSID>,
    session: u32,
) -> Result<(), AccessError> {
    with_pipe_user(pipe, session, |token| {
        if sid.is_some_and(|sid| !token.user_matches(sid)) {
            return Err(rejected("PIPE_CLIENT_USER"));
        }
        Ok(())
    })
}

pub(super) fn pipe_user_sid(pipe: BorrowedHandle<'_>, session: u32) -> Result<String, AccessError> {
    with_pipe_user(pipe, session, |token| {
        token
            .with_user_sid(super::sid_text)
            .ok_or_else(|| rejected("PIPE_CLIENT_USER"))?
    })
}

fn with_pipe_user<T>(
    pipe: BorrowedHandle<'_>,
    session: u32,
    read: impl FnOnce(&ProcessToken) -> Result<T, AccessError>,
) -> Result<T, AccessError> {
    require_no_impersonation()?;
    if unsafe { ImpersonateNamedPipeClient(pipe.as_raw_handle()) } == 0 {
        return Err(rejected("PIPE_CLIENT_USER"));
    }
    let _revert = Revert;
    let mut token = null_mut();
    if unsafe { OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, 1, &mut token) } == 0 {
        return Err(rejected("PIPE_CLIENT_USER"));
    }
    let token = ProcessToken(token);
    if token_u32(&token, TokenImpersonationLevel) != Some(SecurityIdentification as u32)
        || token_u32(&token, TokenSessionId) != Some(session)
    {
        return Err(rejected("PIPE_CLIENT_USER"));
    }
    read(&token)
}

fn token_u32(
    token: &ProcessToken,
    class: windows_sys::Win32::Security::TOKEN_INFORMATION_CLASS,
) -> Option<u32> {
    let mut value = 0u32;
    let mut bytes = 0;
    let read = unsafe {
        GetTokenInformation(
            token.0,
            class,
            std::ptr::addr_of_mut!(value).cast(),
            size_of::<u32>() as u32,
            &mut bytes,
        )
    };
    (read != 0 && bytes == size_of::<u32>() as u32).then_some(value)
}

struct Revert;

impl Drop for Revert {
    fn drop(&mut self) {
        if unsafe { RevertToSelf() } == 0 {
            std::process::abort();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::Security::{EqualSid, GetAce, ACCESS_ALLOWED_ACE, ACE_HEADER};

    #[test]
    fn service_identity_grants_only_limited_query_and_synchronize() {
        let user = "S-1-5-19";
        let mut peer = null_mut();
        assert_ne!(
            unsafe { ConvertStringSidToSidW(wide(user).as_ptr(), &mut peer) },
            0
        );
        let peer = LocalMemory(peer);
        grant_registered_user_process_access(user).unwrap();

        let mut dacl = null_mut();
        let mut descriptor = null_mut();
        assert_eq!(
            unsafe {
                GetSecurityInfo(
                    GetCurrentProcess(),
                    SE_KERNEL_OBJECT,
                    DACL_SECURITY_INFORMATION,
                    null_mut(),
                    null_mut(),
                    &mut dacl,
                    null_mut(),
                    &mut descriptor,
                )
            },
            ERROR_SUCCESS
        );
        let _descriptor = LocalMemory(descriptor);
        assert!(!dacl.is_null());
        let mut allowed = 0;
        for i in 0..u32::from(unsafe { (*dacl).AceCount }) {
            let mut entry = null_mut();
            assert_ne!(unsafe { GetAce(dacl, i, &mut entry) }, 0);
            // ACCESS_ALLOWED_ACE_TYPE is zero in the Windows ACL format.
            if unsafe { (*entry.cast::<ACE_HEADER>()).AceType } == 0 {
                let ace = entry.cast::<ACCESS_ALLOWED_ACE>();
                let sid = unsafe { std::ptr::addr_of_mut!((*ace).SidStart) }.cast();
                if unsafe { EqualSid(sid, peer.0) } != 0 {
                    allowed |= unsafe { (*ace).Mask };
                }
            }
        }
        assert_eq!(allowed, PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE);
    }
}
