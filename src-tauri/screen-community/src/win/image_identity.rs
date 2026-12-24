use sha2::{Digest, Sha256};
use std::ffi::OsString;
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Seek};
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::os::windows::io::{AsRawHandle, BorrowedHandle};
use std::path::{Component, Path, PathBuf, Prefix};
use windows_sys::Win32::Foundation::HANDLE;
use windows_sys::Win32::Security::Cryptography::{
    CertGetCertificateContextProperty, CERT_SHA256_HASH_PROP_ID,
};
use windows_sys::Win32::Security::WinTrust::{
    WTHelperGetProvCertFromChain, WTHelperGetProvSignerFromChain, WTHelperProvDataFromStateData,
    WinVerifyTrust, WINTRUST_ACTION_GENERIC_VERIFY_V2, WINTRUST_DATA, WINTRUST_DATA_0,
    WINTRUST_FILE_INFO, WTD_CHOICE_FILE, WTD_DISABLE_MD2_MD4,
    WTD_REVOCATION_CHECK_CHAIN_EXCLUDE_ROOT, WTD_STATEACTION_CLOSE, WTD_STATEACTION_VERIFY,
    WTD_UI_NONE,
};
use windows_sys::Win32::Storage::FileSystem::{
    FileIdInfo, GetFileInformationByHandle, GetFileInformationByHandleEx,
    BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_EXECUTE, FILE_GENERIC_READ, FILE_ID_INFO,
    FILE_READ_DATA, FILE_SHARE_READ,
};
use windows_sys::Win32::System::Threading::QueryFullProcessImageNameW;

const MAX_EXECUTABLE_BYTES: u64 = 512 * 1024 * 1024;
const PROCESS_IMAGE_FILE_MAPPING: u32 = 44;

#[link(name = "ntdll")]
extern "system" {
    fn NtQueryInformationProcess(
        process: HANDLE,
        information_class: u32,
        information: *const HANDLE,
        information_length: u32,
        return_length: *mut u32,
    ) -> i32;
}

fn refusal(reason: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::PermissionDenied, reason)
}

pub(super) fn file_id(file: &File) -> io::Result<(u64, [u8; 16])> {
    let mut info = FILE_ID_INFO::default();
    if unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileIdInfo,
            (&mut info as *mut FILE_ID_INFO).cast(),
            std::mem::size_of_val(&info) as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok((info.VolumeSerialNumber, info.FileId.Identifier))
}

/// Holds the exact executable and its ancestors against writes and replacement.
pub struct LockedExecutable {
    file: File,
    path: PathBuf,
    _directories: Vec<File>,
}

impl LockedExecutable {
    pub fn verify_running_publisher(
        &self,
        process: BorrowedHandle<'_>,
        expected_publisher: [u8; 32],
    ) -> io::Result<()> {
        self.verify_running_image(process)?;
        if self.publisher()? != expected_publisher {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "running Windows executable has a different Authenticode publisher",
            ));
        }
        Ok(())
    }

    pub fn publisher(&self) -> io::Result<[u8; 32]> {
        let path: Vec<u16> = self.path.as_os_str().encode_wide().chain(Some(0)).collect();
        let mut file = WINTRUST_FILE_INFO {
            cbStruct: std::mem::size_of::<WINTRUST_FILE_INFO>() as u32,
            pcwszFilePath: path.as_ptr(),
            hFile: self.file.as_raw_handle(),
            pgKnownSubject: std::ptr::null_mut(),
        };
        let mut policy = WINTRUST_ACTION_GENERIC_VERIFY_V2;
        let mut trust = WINTRUST_DATA {
            cbStruct: std::mem::size_of::<WINTRUST_DATA>() as u32,
            dwUIChoice: WTD_UI_NONE,
            dwUnionChoice: WTD_CHOICE_FILE,
            Anonymous: WINTRUST_DATA_0 { pFile: &mut file },
            dwStateAction: WTD_STATEACTION_VERIFY,
            dwProvFlags: WTD_REVOCATION_CHECK_CHAIN_EXCLUDE_ROOT | WTD_DISABLE_MD2_MD4,
            ..Default::default()
        };
        // The file, path, and policy state remain alive for both calls. Read the publisher
        // from the verified primary chain, not from a timestamp countersigner or a new path lookup.
        let result = unsafe {
            let status = WinVerifyTrust(
                (-1isize) as _,
                &mut policy,
                (&mut trust as *mut WINTRUST_DATA).cast(),
            );
            let result = if status == 0 {
                Self::verified_publisher(trust.hWVTStateData)
            } else {
                Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    format!(
                        "Windows Authenticode verification failed (0x{:08X})",
                        status as u32
                    ),
                ))
            };
            trust.dwStateAction = WTD_STATEACTION_CLOSE;
            WinVerifyTrust(
                (-1isize) as _,
                &mut policy,
                (&mut trust as *mut WINTRUST_DATA).cast(),
            );
            result
        };
        result
    }

    /// The state is owned by a successful WinVerifyTrust call and stays open until this returns.
    unsafe fn verified_publisher(state: HANDLE) -> io::Result<[u8; 32]> {
        let provider = WTHelperProvDataFromStateData(state);
        if provider.is_null() {
            return Err(refusal("Windows signature provider state unavailable"));
        }
        let signer = WTHelperGetProvSignerFromChain(provider, 0, 0, 0);
        if signer.is_null() {
            return Err(refusal("Windows signature signer chain unavailable"));
        }
        let certificate = WTHelperGetProvCertFromChain(signer, 0);
        if certificate.is_null() || (*certificate).pCert.is_null() {
            return Err(refusal("Windows signing certificate unavailable"));
        }
        let mut digest = [0u8; 32];
        let mut size = digest.len() as u32;
        if CertGetCertificateContextProperty(
            (*certificate).pCert,
            CERT_SHA256_HASH_PROP_ID,
            digest.as_mut_ptr().cast(),
            &mut size,
        ) == 0
            || size as usize != digest.len()
        {
            return Err(refusal("Windows signing certificate digest unavailable"));
        }
        Ok(digest)
    }

    pub fn verify_running_image(&self, process: BorrowedHandle<'_>) -> io::Result<()> {
        let file = self.file.as_raw_handle();
        // This information class takes the executable file handle as input and compares
        // it with the process's image section in the kernel. Unsupported classes fail closed.
        let status = unsafe {
            NtQueryInformationProcess(
                process.as_raw_handle(),
                PROCESS_IMAGE_FILE_MAPPING,
                &file,
                std::mem::size_of::<HANDLE>() as u32,
                std::ptr::null_mut(),
            )
        };
        if status == 0 {
            return Ok(());
        }
        Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!(
                "Windows executable image mapping check failed (NTSTATUS 0x{:08X})",
                status as u32
            ),
        ))
    }

    /// Binds the kernel's image path to the same locked filesystem object. Callers
    /// must independently authenticate the process and its mapped image.
    pub fn verify_running_path(&self, process: BorrowedHandle<'_>) -> io::Result<()> {
        let mut path = vec![0u16; 32_768];
        let mut size = path.len() as u32;
        if unsafe {
            QueryFullProcessImageNameW(process.as_raw_handle(), 0, path.as_mut_ptr(), &mut size)
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        let path = PathBuf::from(OsString::from_wide(&path[..size as usize]));
        let reported = Self::lock(&path)?;
        if file_id(&reported.file)? != file_id(&self.file)? {
            return Err(refusal(
                "running Windows executable has a different image path",
            ));
        }
        Ok(())
    }

    pub fn verify(path: &Path, expected: &str) -> io::Result<Self> {
        if expected.len() != 64
            || !expected
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        {
            return Err(refusal("Windows executable digest pin is invalid"));
        }
        let mut executable = Self::lock(path)?;
        if executable.sha256()? != expected {
            return Err(refusal("Windows executable digest does not match"));
        }
        Ok(executable)
    }

    /// A process that has finished verifying its image can keep that file guarded
    /// without retaining the directory handles used to resolve its identity.
    pub fn into_file(self) -> File {
        self.file
    }

    pub fn sha256(&mut self) -> io::Result<String> {
        self.file.rewind()?;
        let mut digest = Sha256::new();
        let mut chunk = [0; 32 * 1024];
        loop {
            let count = self.file.read(&mut chunk)?;
            if count == 0 {
                break;
            }
            digest.update(&chunk[..count]);
        }
        self.file.rewind()?;
        Ok(format!("{:x}", digest.finalize()))
    }

    /// Stages an exact copy in a fresh slot without following a reparse point or overwriting a cache entry.
    /// The caller supplies a trusted digest from the packaged source and retains the returned image lock through launch.
    pub fn copy_pinned_new(&mut self, destination: &Path, expected: &str) -> io::Result<Self> {
        let directories = Self::lock_ancestors(destination, FILE_SHARE_READ)?;
        let mut target = OpenOptions::new()
            .write(true)
            .create_new(true)
            .share_mode(0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(destination)?;
        self.file.rewind()?;
        let copied = io::copy(&mut self.file, &mut target)?;
        if copied != self.file.metadata()?.len() {
            return Err(refusal("Windows executable copy was incomplete"));
        }
        target.sync_all()?;
        drop(target);
        let verified = Self::verify(destination, expected)?;
        drop(directories);
        Ok(verified)
    }

    pub fn lock_ancestors(path: &Path, share_mode: u32) -> io::Result<Vec<File>> {
        let mut components = path.components();
        if !matches!(components.next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
            || components.next() != Some(Component::RootDir)
            || !components.all(|component| matches!(component, Component::Normal(name) if !name.to_string_lossy().contains(':')))
            || path.file_name().is_none()
        {
            return Err(refusal("Windows executable path is not a local absolute file"));
        }

        let parents: Vec<_> = path
            .ancestors()
            .skip(1)
            .take_while(|parent| parent.file_name().is_some())
            .collect();
        let mut directories = Vec::with_capacity(parents.len());
        for parent in parents.into_iter().rev() {
            let directory = OpenOptions::new()
                .access_mode(FILE_READ_DATA)
                .share_mode(share_mode)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
                .open(parent)?;
            let metadata = directory.metadata()?;
            if !metadata.is_dir() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
            {
                return Err(refusal(
                    "Windows executable parent is not a plain directory",
                ));
            }
            directories.push(directory);
        }

        Ok(directories)
    }

    pub fn lock(path: &Path) -> io::Result<Self> {
        let directories = Self::lock_ancestors(path, FILE_SHARE_READ)?;
        let file = OpenOptions::new()
            .access_mode(FILE_GENERIC_READ | FILE_GENERIC_EXECUTE)
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)?;
        let metadata = file.metadata()?;
        if !metadata.is_file()
            || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
            || metadata.len() == 0
            || metadata.len() > MAX_EXECUTABLE_BYTES
        {
            return Err(refusal(
                "Windows executable is not a plain file within the size limit",
            ));
        }
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return Err(io::Error::last_os_error());
        }
        if info.nNumberOfLinks != 1 {
            return Err(refusal("Windows executable has multiple filesystem links"));
        }

        Ok(Self {
            file,
            path: path.to_path_buf(),
            _directories: directories,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::windows::io::{AsHandle, FromRawHandle, OwnedHandle};
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

    #[test]
    fn limited_process_query_binds_the_kernel_image_path_to_the_locked_file() {
        let process =
            unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, std::process::id()) };
        assert!(!process.is_null());
        let process = unsafe { OwnedHandle::from_raw_handle(process) };
        let own = LockedExecutable::lock(&std::env::current_exe().unwrap()).unwrap();
        own.verify_running_path(process.as_handle()).unwrap();

        let other =
            std::env::temp_dir().join(format!("agentstoz-image-{}", crate::value::new_id()));
        std::fs::write(&other, b"unrelated file").unwrap();
        let result = LockedExecutable::lock(&other)
            .and_then(|wrong| wrong.verify_running_path(process.as_handle()));
        std::fs::remove_file(other).unwrap();
        let error = result.unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(
            error.to_string(),
            "running Windows executable has a different image path"
        );
    }
}
