//! Uses an on-demand, limited interactive task to start a Workroom outside the app's Job.
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use windows::core::{Interface, BSTR};
use windows::Win32::Foundation::{VARIANT_FALSE, VARIANT_TRUE};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::System::TaskScheduler::{
    IExecAction, IRegisteredTask, ITaskFolder, ITaskService, TaskScheduler, TASK_ACTION_EXEC,
    TASK_CREATE, TASK_LOGON_INTERACTIVE_TOKEN, TASK_RUNLEVEL_LUA, TASK_RUN_USE_SESSION_ID,
};
use windows::Win32::System::Variant::VARIANT;
use windows_sys::Win32::System::RemoteDesktop::ProcessIdToSessionId;

struct Apartment;
impl Apartment {
    fn open() -> io::Result<Self> {
        // The private Workroom dispatcher owns this thread. A successful init must be paired.
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }
            .ok()
            .map_err(from_com)?;
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

fn from_com(error: windows::core::Error) -> io::Error {
    io::Error::other(format!(
        "Windows Task Scheduler HRESULT 0x{:08X}",
        error.code().0 as u32
    ))
}

fn current_session() -> io::Result<i32> {
    let mut session = 0;
    if unsafe { ProcessIdToSessionId(std::process::id(), &mut session) } == 0 {
        return Err(io::Error::last_os_error());
    }
    i32::try_from(session)
        .ok()
        .filter(|session| *session > 0)
        .ok_or_else(|| io::ErrorKind::Unsupported.into())
}

fn service() -> io::Result<ITaskService> {
    // COM is initialized on this thread by Apartment.
    unsafe {
        let service: ITaskService =
            CoCreateInstance(&TaskScheduler, None, CLSCTX_INPROC_SERVER).map_err(from_com)?;
        let empty = VARIANT::default();
        service
            .Connect(&empty, &empty, &empty, &empty)
            .map_err(from_com)?;
        Ok(service)
    }
}

pub(crate) fn available() -> bool {
    (|| -> io::Result<()> {
        let _apartment = Apartment::open()?;
        current_session()?;
        service()?;
        Ok(())
    })()
    .is_ok()
}

pub(crate) struct WorkroomTask {
    folder: ITaskFolder,
    task: IRegisteredTask,
    name: BSTR,
    session: i32,
    _apartment: Apartment,
}

impl WorkroomTask {
    pub(crate) fn register(broker: &Path, nonce: &str) -> io::Result<Self> {
        let apartment = Apartment::open()?;
        let session = current_session()?;
        let service = service()?;
        let name = BSTR::from(format!("AgentsToZ-Workroom-{nonce}"));
        let empty = VARIANT::default();
        let folder;
        let task;
        // The path comes from the signed Main's locked cache. The argument is only a random
        // rendezvous ID and this process ID; launch details pass over the verified pipe.
        unsafe {
            folder = service.GetFolder(&BSTR::from("\\")).map_err(from_com)?;
            let definition = service.NewTask(0).map_err(from_com)?;
            let principal = definition.Principal().map_err(from_com)?;
            principal
                .SetLogonType(TASK_LOGON_INTERACTIVE_TOKEN)
                .map_err(from_com)?;
            principal.SetRunLevel(TASK_RUNLEVEL_LUA).map_err(from_com)?;
            let settings = definition.Settings().map_err(from_com)?;
            settings
                .SetAllowDemandStart(VARIANT_TRUE)
                .map_err(from_com)?;
            settings
                .SetExecutionTimeLimit(&BSTR::from("PT0S"))
                .map_err(from_com)?;
            settings
                .SetDisallowStartIfOnBatteries(VARIANT_FALSE)
                .map_err(from_com)?;
            settings
                .SetStopIfGoingOnBatteries(VARIANT_FALSE)
                .map_err(from_com)?;
            let action: IExecAction = definition
                .Actions()
                .map_err(from_com)?
                .Create(TASK_ACTION_EXEC)
                .map_err(from_com)?
                .cast()
                .map_err(from_com)?;
            let path: Vec<_> = broker.as_os_str().encode_wide().collect();
            action.SetPath(&BSTR::from_wide(&path)).map_err(from_com)?;
            let working_directory: Vec<_> = broker
                .parent()
                .ok_or(io::ErrorKind::InvalidInput)?
                .as_os_str()
                .encode_wide()
                .collect();
            action
                .SetWorkingDirectory(&BSTR::from_wide(&working_directory))
                .map_err(from_com)?;

            let arguments = format!("--agentstoz-workroom-task {nonce} {}", std::process::id());
            action
                .SetArguments(&BSTR::from(arguments))
                .map_err(from_com)?;

            // TASK_CREATE is intentional. A fresh task never replaces another definition.
            // No password, remote server, elevated principal or automatic trigger is configured.
            task = folder
                .RegisterTaskDefinition(
                    &name,
                    &definition,
                    TASK_CREATE.0,
                    &empty,
                    &empty,
                    TASK_LOGON_INTERACTIVE_TOKEN,
                    &empty,
                )
                .map_err(from_com)?;
        }
        Ok(Self {
            folder,
            task,
            name,
            session,
            _apartment: apartment,
        })
    }

    pub(crate) fn start(&self) -> io::Result<()> {
        unsafe {
            self.task.RunEx(
                &VARIANT::default(),
                TASK_RUN_USE_SESSION_ID.0,
                self.session,
                &BSTR::new(),
            )
        }
        .map(|_| ())
        .map_err(from_com)
    }
}

impl Drop for WorkroomTask {
    fn drop(&mut self) {
        // Removing a definition doesn't stop its running program. An abandoned definition has
        // no trigger and contains only the expired named-pipe rendezvous.
        if let Err(error) = unsafe { self.folder.DeleteTask(&self.name, 0) } {
            eprintln!(
                "[WindowsWorkroom] task definition cleanup failed: 0x{:08X}",
                error.code().0 as u32
            );
        }
    }
}
