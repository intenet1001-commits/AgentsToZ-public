//! The Windows Platform Crypto Provider inherits the parent DACL during profile key creation.
use std::ffi::OsString;
use std::fs::OpenOptions;
use std::os::windows::ffi::OsStringExt;
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::AsRawHandle;
use std::path::{Component, Path, PathBuf};
use std::ptr::null_mut;

use windows_sys::Win32::Foundation::ERROR_SUCCESS;
use windows_sys::Win32::Security::Authorization::{
    GetSecurityInfo, SetSecurityInfo, SE_FILE_OBJECT,
};
use windows_sys::Win32::Security::Cryptography::{
    NCryptGetProperty, NCRYPT_SILENT_FLAG, NCRYPT_UNIQUE_NAME_PROPERTY,
};
use windows_sys::Win32::Security::{
    EqualSid, GetSecurityDescriptorDacl, DACL_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION,
    PROTECTED_DACL_SECURITY_INFORMATION,
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE,
    READ_CONTROL, WRITE_DAC,
};
use windows_sys::Win32::UI::Shell::FOLDERID_LocalAppData;

use super::{cng, rejected, store, AccessError, KeyDescriptor, LocalMemory, ServiceSid, TpmKey};

fn provider_path(key: &TpmKey) -> Result<PathBuf, AccessError> {
    let mut path = [0u16; 1024];
    let mut used = 0;
    cng(unsafe {
        NCryptGetProperty(
            key.handle,
            NCRYPT_UNIQUE_NAME_PROPERTY,
            path.as_mut_ptr().cast(),
            std::mem::size_of_val(&path) as u32,
            &mut used,
            NCRYPT_SILENT_FLAG,
        )
    })?;
    let count = used as usize / 2;
    if used % 2 != 0
        || count < 2
        || count > path.len()
        || path[count - 1] != 0
        || path[..count - 1].contains(&0)
    {
        return Err(rejected("DESCRIPTOR"));
    }
    Ok(OsString::from_wide(&path[..count - 1]).into())
}

fn is_provider_file(path: &Path, local: &Path) -> bool {
    let root = local.join("Microsoft").join("Crypto").join("PCPKSP");
    let Ok(relative) = path.strip_prefix(root) else {
        return false;
    };
    let mut parts = relative.components();
    let (Some(Component::Normal(container)), Some(Component::Normal(file)), None) =
        (parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    let file = Path::new(file);
    let Some(extension) = file.extension().and_then(|extension| extension.to_str()) else {
        return false;
    };
    let is_hash = |part: Option<&str>| {
        part.is_some_and(|part| {
            part.len() == 40 && part.bytes().all(|byte| byte.is_ascii_hexdigit())
        })
    };
    extension.eq_ignore_ascii_case("PCPKEY")
        && is_hash(container.to_str())
        && is_hash(file.file_stem().and_then(|name| name.to_str()))
}

pub(super) fn protect(
    key: &TpmKey,
    sid: &ServiceSid,
    desired: &KeyDescriptor,
) -> Result<(), AccessError> {
    let path = provider_path(key)?;
    let local = store::known_folder(&FOLDERID_LocalAppData).map_err(|_| rejected("DESCRIPTOR"))?;
    if !is_provider_file(&path, &local) {
        return Err(rejected("DESCRIPTOR"));
    }
    let directory = path.parent().ok_or_else(|| rejected("DESCRIPTOR"))?;
    let _directories =
        store::lock_plain_directory_chain(directory).map_err(|_| rejected("DESCRIPTOR"))?;
    let file = OpenOptions::new()
        .access_mode(READ_CONTROL | WRITE_DAC | FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|_| rejected("DESCRIPTOR"))?;
    store::check_single_link_file(&file).map_err(|_| rejected("DESCRIPTOR"))?;

    let mut owner = null_mut();
    let mut actual = null_mut();
    let status = unsafe {
        GetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION,
            &mut owner,
            null_mut(),
            null_mut(),
            null_mut(),
            &mut actual,
        )
    };
    let _actual = LocalMemory(actual);
    if status != ERROR_SUCCESS || owner.is_null() || unsafe { EqualSid(owner, sid.pointer()) } == 0
    {
        return Err(rejected("DESCRIPTOR"));
    }
    let mut present = 0;
    let mut dacl = null_mut();
    let mut defaulted = 0;
    if unsafe {
        GetSecurityDescriptorDacl(desired.memory.0, &mut present, &mut dacl, &mut defaulted)
    } == 0
        || present == 0
        || dacl.is_null()
    {
        return Err(rejected("DESCRIPTOR"));
    }
    let status = unsafe {
        SetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            dacl,
            null_mut(),
        )
    };
    if status != ERROR_SUCCESS {
        return Err(rejected("DESCRIPTOR"));
    }
    store::verify_policy(&file, sid).map_err(|_| rejected("DESCRIPTOR"))
}
