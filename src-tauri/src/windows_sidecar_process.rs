//! Launches the Windows sidecar with only stdio inherited. Its stdin is an
//! EOF-only lifetime pipe whose write handle stays with the supervising app.

use crate::windows_signed_sidecar::LockedBundledSidecar;
use agentstoz_screen_community::win::image_identity::LockedExecutable;
use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsHandle, AsRawHandle, FromRawHandle, OwnedHandle};
use std::os::windows::process::ExitStatusExt;
use std::process::{Command, ExitStatus};
use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::{
    DuplicateHandle, DUPLICATE_SAME_ACCESS, HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0,
    WAIT_TIMEOUT,
};
use windows_sys::Win32::System::JobObjects::IsProcessInJob;
use windows_sys::Win32::System::Pipes::CreatePipe;
use windows_sys::Win32::System::Threading::{
    CreateProcessW, DeleteProcThreadAttributeList, GetCurrentProcess, GetExitCodeProcess,
    InitializeProcThreadAttributeList, ResumeThread, TerminateProcess, UpdateProcThreadAttribute,
    WaitForSingleObject, CREATE_NO_WINDOW, CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT,
    EXTENDED_STARTUPINFO_PRESENT, INFINITE, LPPROC_THREAD_ATTRIBUTE_LIST, PROCESS_INFORMATION,
    PROC_THREAD_ATTRIBUTE_HANDLE_LIST, STARTF_USESTDHANDLES, STARTUPINFOEXW,
};

fn check(value: i32) -> io::Result<()> {
    if value == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

fn in_job(process: HANDLE) -> io::Result<bool> {
    let mut answer = 0;
    check(unsafe { IsProcessInJob(process, null_mut(), &mut answer) })?;
    Ok(answer != 0)
}

/// A desktop already confined to someone else's lifetime job may use ordinary Workrooms.
pub(crate) fn independent_workroom_available() -> io::Result<bool> {
    in_job(unsafe { GetCurrentProcess() }).map(|member| !member)
}

fn owned(handle: HANDLE) -> OwnedHandle {
    debug_assert!(!handle.is_null() && handle != INVALID_HANDLE_VALUE);
    // Every caller supplies a newly allocated handle returned by a successful Win32 call.
    unsafe { OwnedHandle::from_raw_handle(handle) }
}

fn inheritable(handle: &impl AsRawHandle) -> io::Result<OwnedHandle> {
    let current = unsafe { GetCurrentProcess() };
    let mut copy = null_mut();
    check(unsafe {
        DuplicateHandle(
            current,
            handle.as_raw_handle(),
            current,
            &mut copy,
            0,
            1,
            DUPLICATE_SAME_ACCESS,
        )
    })?;
    Ok(owned(copy))
}

fn private_pipe() -> io::Result<(OwnedHandle, OwnedHandle)> {
    let (mut read, mut write) = (null_mut(), null_mut());
    check(unsafe { CreatePipe(&mut read, &mut write, null(), 0) })?;
    Ok((owned(read), owned(write)))
}

struct HandleList<'a> {
    _storage: Vec<usize>,
    _handles: &'a [HANDLE],
    pointer: LPPROC_THREAD_ATTRIBUTE_LIST,
}

impl<'a> HandleList<'a> {
    fn new(handles: &'a [HANDLE]) -> io::Result<Self> {
        let mut size = 0;
        // First call requests the size. A pointer-aligned buffer owns the initialized list.
        unsafe { InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut size) };
        if size == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut storage = vec![0usize; size.div_ceil(std::mem::size_of::<usize>())];
        let pointer = storage.as_mut_ptr().cast();
        check(unsafe { InitializeProcThreadAttributeList(pointer, 1, 0, &mut size) })?;
        let result = Self {
            _storage: storage,
            _handles: handles,
            pointer,
        };
        check(unsafe {
            UpdateProcThreadAttribute(
                pointer,
                0,
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                handles.as_ptr().cast(),
                std::mem::size_of_val(handles),
                null_mut(),
                null_mut(),
            )
        })?;
        Ok(result)
    }
}

impl Drop for HandleList<'_> {
    fn drop(&mut self) {
        unsafe { DeleteProcThreadAttributeList(self.pointer) };
    }
}

fn nul_terminated(value: &OsStr) -> io::Result<Vec<u16>> {
    let mut wide: Vec<u16> = value.encode_wide().collect();
    if wide.contains(&0) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    wide.push(0);
    Ok(wide)
}

fn bundled_working_directory(executable: &OsStr) -> io::Result<Vec<u16>> {
    let directory = std::path::Path::new(executable)
        .parent()
        .filter(|path| path.is_absolute())
        .ok_or(io::ErrorKind::InvalidInput)?;
    nul_terminated(directory.as_os_str())
}

enum SidecarMode {
    LocalApi,
    WorkroomWorker,
    WorkroomBroker,
}

fn environment(command: &Command, mode: &SidecarMode) -> io::Result<Vec<u16>> {
    let mut values: BTreeMap<OsString, (OsString, OsString)> = std::env::vars_os()
        .filter(|(key, _)| match mode {
            SidecarMode::LocalApi => true,
            SidecarMode::WorkroomWorker | SidecarMode::WorkroomBroker => {
                ["SYSTEMROOT", "WINDIR", "TEMP", "TMP"]
                    .iter()
                    .any(|allowed| key.eq_ignore_ascii_case(allowed))
            }
        })
        .map(|(key, value)| (key.to_ascii_uppercase(), (key, value)))
        .collect();
    if matches!(mode, SidecarMode::LocalApi) {
        for (key, value) in command.get_envs() {
            if let Some(value) = value {
                values.insert(key.to_ascii_uppercase(), (key.to_owned(), value.to_owned()));
            } else {
                values.remove(&key.to_ascii_uppercase());
            }
        }
    }
    let mut block = Vec::new();
    for (key, value) in values.into_values() {
        let mut key = nul_terminated(&key)?;
        *key.last_mut().unwrap() = u16::from(b'=');
        block.extend(key);
        block.extend(nul_terminated(&value)?);
    }
    if block.is_empty() {
        block.push(0);
    }
    block.push(0);
    Ok(block)
}

pub(crate) struct WindowsSidecarProcess {
    process: OwnedHandle,
    pid: u32,
    owner_pipe: Option<OwnedHandle>,
}

impl WindowsSidecarProcess {
    pub(crate) fn spawn(
        command: &Command,
        stdout: &File,
        stderr: &File,
        identity: Option<&LockedBundledSidecar>,
    ) -> io::Result<Self> {
        let (stdin, owner_pipe) = private_pipe()?;
        let mut child = Self::spawn_image(
            command,
            SidecarMode::LocalApi,
            &stdin,
            stdout,
            stderr,
            identity.map(LockedBundledSidecar::image),
        )?;
        child.owner_pipe = Some(owner_pipe);
        Ok(child)
    }

    /// A Windows Workroom worker inherits exactly two private frame streams and a diagnostic sink.
    /// Its executable must already be pinned. The image lock ends after the kernel mapping is verified
    /// and the worker is resumed, before the broker publishes any connection record.
    pub(crate) fn spawn_workroom_worker(
        command: &Command,
        stderr: &File,
        identity: LockedBundledSidecar,
    ) -> io::Result<(Self, File, File)> {
        let (child_stdin, request_writer) = private_pipe()?;
        let (reply_reader, child_stdout) = private_pipe()?;
        let child = Self::spawn_image(
            command,
            SidecarMode::WorkroomWorker,
            &child_stdin,
            &child_stdout,
            stderr,
            Some(identity.image()),
        )?;
        Ok((child, request_writer.into(), reply_reader.into()))
    }

    pub(crate) fn spawn_workroom_broker(
        command: &Command,
        output: &File,
        identity: &LockedExecutable,
    ) -> io::Result<(Self, File)> {
        let (child_stdin, writer) = private_pipe()?;
        let child = Self::spawn_image(
            command,
            SidecarMode::WorkroomBroker,
            &child_stdin,
            output,
            output,
            Some(identity),
        )?;
        Ok((child, writer.into()))
    }

    fn spawn_image(
        command: &Command,
        mode: SidecarMode,
        stdin: &impl AsRawHandle,
        stdout: &impl AsRawHandle,
        stderr: &File,
        identity: Option<&LockedExecutable>,
    ) -> io::Result<Self> {
        if !std::path::Path::new(command.get_program()).is_absolute()
            || command.get_args().len() != 0
            || command.get_current_dir().is_some()
        {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        // The ConPTY worker must start in the installation, even when an external
        // launcher gives Main a protected WindowsApps process directory.
        let directory = bundled_working_directory(command.get_program())?;
        let executable = nul_terminated(command.get_program())?;
        let mut argv = vec![u16::from(b'"')];
        argv.extend_from_slice(&executable[..executable.len() - 1]);
        argv.push(u16::from(b'"'));
        match mode {
            SidecarMode::LocalApi => {}
            SidecarMode::WorkroomWorker => {
                argv.extend(" --agentstoz-workroom-pty-worker".encode_utf16())
            }
            SidecarMode::WorkroomBroker => {
                argv.extend(" --agentstoz-workroom-pty-broker".encode_utf16())
            }
        }
        argv.push(0);
        let environment = environment(command, &mode)?;
        let stdin = inheritable(stdin)?;
        let stdout = inheritable(stdout)?;
        let stderr = inheritable(stderr)?;
        let handles = [
            stdin.as_raw_handle(),
            stdout.as_raw_handle(),
            stderr.as_raw_handle(),
        ];
        let attributes = HandleList::new(&handles)?;
        let mut startup: STARTUPINFOEXW = unsafe { std::mem::zeroed() };
        startup.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        startup.StartupInfo.hStdInput = handles[0];
        startup.StartupInfo.hStdOutput = handles[1];
        startup.StartupInfo.hStdError = handles[2];
        startup.lpAttributeList = attributes.pointer;
        let mut info: PROCESS_INFORMATION = unsafe { std::mem::zeroed() };
        let mut flags =
            EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW;
        if identity.is_some() {
            flags |= CREATE_SUSPENDED;
        }
        let durable = matches!(mode, SidecarMode::WorkroomBroker);

        check(unsafe {
            CreateProcessW(
                executable.as_ptr(),
                argv.as_mut_ptr(),
                null(),
                null(),
                1,
                flags,
                environment.as_ptr().cast(),
                directory.as_ptr(),
                &startup.StartupInfo,
                &mut info,
            )
        })?;
        let thread = owned(info.hThread);
        let child = Self {
            process: owned(info.hProcess),
            pid: info.dwProcessId,
            owner_pipe: None,
        };
        if let Some(identity) = identity {
            let verified = identity
                .verify_running_image(child.process.as_handle())
                .and_then(|()| {
                    if durable && in_job(child.process.as_raw_handle())? {
                        return Err(io::Error::new(
                            io::ErrorKind::PermissionDenied,
                            "independent Workroom inherited an app job",
                        ));
                    }
                    Ok(())
                })
                .and_then(|()| match unsafe { ResumeThread(thread.as_raw_handle()) } {
                    1 => Ok(()),
                    u32::MAX => Err(io::Error::last_os_error()),
                    _ => Err(io::Error::other("unexpected Windows sidecar suspend count")),
                });
            if let Err(error) = verified {
                if let Err(cleanup) = child.kill() {
                    return Err(io::Error::other(format!(
                        "{error}. Suspended child termination failed: {cleanup}"
                    )));
                }
                return Err(error);
            }
        }
        Ok(child)
    }

    pub(crate) fn id(&self) -> u32 {
        self.pid
    }

    pub(crate) fn private_peer_handle(&self) -> io::Result<OwnedHandle> {
        self.process.try_clone()
    }

    pub(crate) fn close_owner_pipe(&mut self) {
        self.owner_pipe.take();
    }

    fn wait_for_exit(&self, timeout_ms: u32) -> io::Result<Option<ExitStatus>> {
        match unsafe { WaitForSingleObject(self.process.as_raw_handle(), timeout_ms) } {
            WAIT_OBJECT_0 => {
                let mut code = 0;
                check(unsafe { GetExitCodeProcess(self.process.as_raw_handle(), &mut code) })?;
                Ok(Some(ExitStatus::from_raw(code)))
            }
            WAIT_TIMEOUT => Ok(None),
            _ => Err(io::Error::last_os_error()),
        }
    }

    pub(crate) fn try_wait(&self) -> io::Result<Option<ExitStatus>> {
        self.wait_for_exit(0)
    }

    pub(crate) fn wait(&self) -> io::Result<ExitStatus> {
        self.wait_for_exit(INFINITE)?
            .ok_or_else(|| io::ErrorKind::TimedOut.into())
    }

    pub(crate) fn kill(&self) -> io::Result<()> {
        match check(unsafe { TerminateProcess(self.process.as_raw_handle(), 1) }) {
            Err(error) if self.try_wait()?.is_none() => Err(error),
            _ => Ok(()),
        }
    }
}

#[cfg(test)]
mod cwd_tests {
    use super::*;

    #[test]
    fn bundled_working_directory_is_absolute_and_preserves_windows_paths() {
        let root = OsStr::new(r"C:\Program Files\AgentsToZ\리소스");
        let executable = std::path::Path::new(root).join("agentstoz-api-sidecar.exe");
        assert_eq!(
            bundled_working_directory(executable.as_os_str()).unwrap(),
            nul_terminated(root).unwrap()
        );
        assert!(bundled_working_directory(OsStr::new("agentstoz-api-sidecar.exe")).is_err());
    }
}
