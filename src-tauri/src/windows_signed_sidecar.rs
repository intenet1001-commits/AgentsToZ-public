use agentstoz_screen_community::win::image_identity::LockedExecutable;
use std::io;
use std::os::windows::io::{AsHandle, FromRawHandle, OwnedHandle};
use std::path::Path;
use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_INFORMATION};

pub(crate) struct LockedBundledSidecar(LockedExecutable);

impl LockedBundledSidecar {
    pub(crate) fn protect_if_signed(path: &Path) -> io::Result<Option<Self>> {
        Self::pin()
            .map(|digest| Self::verify(path, digest))
            .transpose()
    }

    pub(crate) fn verify_current_main(&self) -> io::Result<[u8; 32]> {
        let path = std::env::current_exe()?;
        let process = unsafe { OpenProcess(PROCESS_QUERY_INFORMATION, 0, std::process::id()) };
        if process.is_null() {
            return Err(io::Error::last_os_error());
        }
        let process = unsafe { OwnedHandle::from_raw_handle(process) };
        let publisher = self.0.publisher()?;
        LockedExecutable::lock(&path)?.verify_running_publisher(process.as_handle(), publisher)?;
        Ok(publisher)
    }

    pub(crate) fn image(&self) -> &LockedExecutable {
        &self.0
    }

    pub(crate) fn pin() -> Option<&'static str> {
        option_env!("AGENTSTOZ_WINDOWS_SIGNED_SIDECAR_SHA256")
    }

    fn verify(path: &Path, expected: &str) -> io::Result<Self> {
        LockedExecutable::verify(path, expected).map(Self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::windows_sidecar_process::WindowsSidecarProcess;
    use sha2::{Digest, Sha256};
    use std::fs::{self, File, OpenOptions};
    use std::process::{Command, Stdio};
    use std::time::{SystemTime, UNIX_EPOCH};

    struct Scratch(std::path::PathBuf);
    impl Scratch {
        fn new() -> Self {
            let suffix = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "agentstoz-sidecar-lock-{}-{suffix}",
                std::process::id()
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn verified_executable_can_start_while_replacement_and_writes_are_locked() {
        let scratch = Scratch::new();
        let bundled = scratch.0.join("resources");
        fs::create_dir(&bundled).unwrap();
        let executable = bundled.join("agentstoz-api-sidecar.exe");
        let cmd = Path::new(&std::env::var_os("SystemRoot").unwrap())
            .join("System32")
            .join("cmd.exe");
        fs::copy(cmd, &executable).unwrap();
        let expected = format!("{:x}", Sha256::digest(fs::read(&executable).unwrap()));

        assert!(LockedBundledSidecar::verify(&executable, &"0".repeat(64)).is_err());
        let approved = LockedBundledSidecar::verify(&executable, &expected).unwrap();
        assert!(OpenOptions::new().write(true).open(&executable).is_err());
        assert!(fs::rename(&executable, bundled.join("replaced.exe")).is_err());
        assert!(fs::rename(&bundled, scratch.0.join("renamed-resources")).is_err());
        let status = Command::new(&executable)
            .args(["/d", "/c", "exit 0"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap();
        assert!(status.success());
        drop(approved);
        fs::rename(&executable, bundled.join("replaced.exe")).unwrap();
    }

    #[test]
    fn refuses_a_hard_link_to_the_same_bytes() {
        let scratch = Scratch::new();
        let original = scratch.0.join("sidecar.exe");
        let alias = scratch.0.join("alias.exe");
        fs::write(&original, b"same image").unwrap();
        fs::hard_link(&original, &alias).unwrap();
        let expected = format!("{:x}", Sha256::digest(b"same image"));
        assert!(LockedBundledSidecar::verify(&original, &expected).is_err());
    }

    #[test]
    fn an_unsigned_running_image_cannot_establish_a_publisher() {
        let path = std::env::current_exe().unwrap();
        let executable = LockedExecutable::lock(&path).unwrap();
        let process = unsafe { OpenProcess(PROCESS_QUERY_INFORMATION, 0, std::process::id()) };
        assert!(!process.is_null());
        let process = unsafe { OwnedHandle::from_raw_handle(process) };
        executable
            .verify_running_image(process.as_handle())
            .unwrap();
        let error = executable.publisher().unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
    }

    #[test]
    fn resumes_only_the_validated_image_even_when_another_file_has_identical_bytes() {
        let scratch = Scratch::new();
        let executable = scratch.0.join("sidecar.exe");
        let duplicate = scratch.0.join("copy.exe");
        let cmd = Path::new(&std::env::var_os("SystemRoot").unwrap())
            .join("System32")
            .join("cmd.exe");
        fs::copy(cmd, &executable).unwrap();
        fs::copy(&executable, &duplicate).unwrap();
        let digest = format!("{:x}", Sha256::digest(fs::read(&executable).unwrap()));
        let approved = LockedBundledSidecar::verify(&executable, &digest).unwrap();
        let log = File::create(scratch.0.join("output.log")).unwrap();

        let wrong_image = match WindowsSidecarProcess::spawn(
            &Command::new(duplicate),
            &log,
            &log,
            Some(&approved),
        ) {
            Ok(mut child) => {
                child.close_owner_pipe();
                let _ = child.kill();
                panic!("resumed a different file with the same bytes");
            }
            Err(error) => error,
        };
        assert_eq!(wrong_image.kind(), io::ErrorKind::PermissionDenied);
        assert!(wrong_image
            .to_string()
            .contains("image mapping check failed"));

        let mut child =
            WindowsSidecarProcess::spawn(&Command::new(executable), &log, &log, Some(&approved))
                .unwrap();
        child.close_owner_pipe();
        assert!(child.wait().unwrap().success());
    }
}
