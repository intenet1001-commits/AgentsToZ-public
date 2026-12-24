//! A Windows Workroom owns one independent PTY worker for the lifetime of the session.
use crate::windows_sidecar_process::{independent_workroom_available, WindowsSidecarProcess};
use crate::windows_signed_sidecar::LockedBundledSidecar;
use crate::windows_workroom_task::WorkroomTask;
use agentstoz_screen_community::win::{
    image_identity::LockedExecutable,
    pipe_io::event,
    workroom_pipe::{bootstrap_request, WindowsWorkroomPipe, MAX_REPLY, MAX_REQUEST},
    workroom_registry::{WindowsWorkroomRegistry, WorkroomRegistration},
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::windows::ffi::OsStringExt;
use std::os::windows::fs::MetadataExt;
use std::os::windows::io::{AsHandle, AsRawHandle, BorrowedHandle, FromRawHandle, OwnedHandle};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::WAIT_TIMEOUT;
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_SHARE_READ, FILE_SHARE_WRITE,
};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, QueryFullProcessImageNameW, SetEvent, TerminateProcess,
    WaitForSingleObject, PROCESS_QUERY_INFORMATION, PROCESS_SYNCHRONIZE,
};

const CACHE: &str = "wr-win-v1";
const CACHE_SLOT_HEX: usize = 32;
const BROKER: &str = "agentstoz-workroom-broker.exe";
const WORKER: &str = "agentstoz-workroom-pty-worker.exe";
const PTY_RUNTIME: &str = "pty-runtime";
const BOOT_LIMIT: usize = 128 * 1024;
const TASK_CONNECT_TIMEOUT: Duration = Duration::from_secs(8);
const WORKER_START_TIMEOUT_MS: u32 = 8_000;
const RUNTIME_MAX_BYTES: u64 = 16 * 1024 * 1024;
const RUNTIME_MAX_ENTRIES: usize = 512;

fn invalid() -> io::Error {
    io::ErrorKind::InvalidInput.into()
}

fn launch_step<T>(phase: &str, result: io::Result<T>) -> io::Result<T> {
    result.inspect_err(|error| {
        eprintln!("[WindowsWorkroom] {phase} failed: {error}");
    })
}

fn random() -> io::Result<[u8; 32]> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|error| io::Error::other(error.to_string()))?;
    Ok(bytes)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn valid_slot(name: &str) -> bool {
    name.len() == CACHE_SLOT_HEX && lower_hex(name)
}

fn lower_hex(text: &str) -> bool {
    text.bytes()
        .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn bootstrap_key(nonce: &[u8; 32]) -> [u8; 32] {
    let mut digest = Sha256::new();
    digest.update(b"agentstoz-workroom-bootstrap-v1");
    digest.update(nonce);
    digest.finalize().into()
}

fn open_peer(pid: u32) -> io::Result<OwnedHandle> {
    let raw = unsafe { OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_SYNCHRONIZE, 0, pid) };
    if raw.is_null() {
        return Err(io::Error::last_os_error());
    }
    let peer = unsafe { OwnedHandle::from_raw_handle(raw) };
    if unsafe { WaitForSingleObject(peer.as_raw_handle(), 0) } != WAIT_TIMEOUT {
        return Err(io::ErrorKind::NotFound.into());
    }
    Ok(peer)
}

/// The rendezvous ID is carried on the task command line, so it is not an authority.
/// This verifies the OS process and keeps its image locked independently of that ID.
fn main_peer(pid: u32, expected: &str) -> io::Result<(OwnedHandle, LockedExecutable)> {
    let peer = open_peer(pid)?;
    let mut path = vec![0u16; 32768];
    let mut size = path.len() as u32;
    if unsafe { QueryFullProcessImageNameW(peer.as_raw_handle(), 0, path.as_mut_ptr(), &mut size) }
        == 0
    {
        return Err(io::Error::last_os_error());
    }
    let image = LockedExecutable::verify(
        &PathBuf::from(OsString::from_wide(&path[..size as usize])),
        expected,
    )?;
    image.verify_running_image(peer.as_handle())?;
    image.verify_running_path(peer.as_handle())?;
    Ok((peer, image))
}

pub(crate) fn launch_available() -> io::Result<bool> {
    Ok(independent_workroom_available()? || crate::windows_workroom_task::available())
}

fn read_frame(input: &mut impl Read, limit: usize) -> io::Result<Vec<u8>> {
    let mut header = [0; 4];
    input.read_exact(&mut header)?;
    let size = u32::from_be_bytes(header) as usize;
    if !(2..=limit).contains(&size) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut bytes = vec![0; size];
    input.read_exact(&mut bytes)?;
    Ok(bytes)
}

fn write_frame(output: &mut impl Write, bytes: &[u8], limit: usize) -> io::Result<()> {
    if !(2..=limit).contains(&bytes.len()) {
        return Err(invalid());
    }
    output.write_all(&(bytes.len() as u32).to_be_bytes())?;
    output.write_all(bytes)?;
    output.flush()
}

fn sink() -> io::Result<File> {
    OpenOptions::new().write(true).open("NUL")
}

fn runtime_entries(
    root: &Path,
    mut visit: impl FnMut(&Path, bool) -> io::Result<()>,
) -> io::Result<()> {
    fn walk(
        path: &Path,
        remaining: &mut usize,
        budget: &mut u64,
        visit: &mut impl FnMut(&Path, bool) -> io::Result<()>,
    ) -> io::Result<()> {
        *remaining = remaining.checked_sub(1).ok_or_else(invalid)?;
        let metadata = fs::symlink_metadata(path)?;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        if metadata.is_dir() {
            // Keep the directory's exact object checked while enumerating its children.
            let _directories =
                LockedExecutable::lock_ancestors(&path.join("entry"), FILE_SHARE_READ)?;
            visit(path, true)?;
            for entry in fs::read_dir(path)? {
                walk(&entry?.path(), remaining, budget, visit)?;
            }
        } else if metadata.is_file() {
            *budget = budget.checked_sub(metadata.len()).ok_or_else(invalid)?;
            visit(path, false)?;
        } else {
            return Err(invalid());
        }
        Ok(())
    }
    let mut remaining = RUNTIME_MAX_ENTRIES;
    let mut bytes = RUNTIME_MAX_BYTES;
    walk(root, &mut remaining, &mut bytes, &mut visit)
}

fn lock_runtime(root: &Path) -> io::Result<Vec<LockedExecutable>> {
    let mut files = Vec::new();
    runtime_entries(root, |path, directory| {
        if !directory {
            files.push(LockedExecutable::lock(path)?);
        }
        Ok(())
    })?;
    if files.is_empty() {
        return Err(invalid());
    }
    Ok(files)
}

fn stage_cache(
    app_data: &Path,
    installed_sidecar: &Path,
) -> io::Result<(PathBuf, LockedExecutable)> {
    let mut sidecar = launch_step(
        "installed-sidecar",
        LockedExecutable::verify(
            installed_sidecar,
            LockedBundledSidecar::pin().ok_or_else(invalid)?,
        ),
    )?;
    let main_path = std::env::current_exe()?;
    // Main has already verified its publisher and mapped image against the installed sidecar.
    let mut main = LockedExecutable::lock(&main_path)?;
    // The pseudo handle refers to the calling process and remains valid here.
    main.verify_running_image(unsafe { BorrowedHandle::borrow_raw(GetCurrentProcess()) })?;
    let main_hash = main.sha256()?;
    let cache = app_data.join(CACHE);
    let _parent = LockedExecutable::lock_ancestors(&cache, FILE_SHARE_READ | FILE_SHARE_WRITE)?;
    if let Err(error) = fs::create_dir(&cache) {
        if error.kind() != io::ErrorKind::AlreadyExists {
            return Err(error);
        }
    }
    let _cache =
        LockedExecutable::lock_ancestors(&cache.join("slot"), FILE_SHARE_READ | FILE_SHARE_WRITE)?;
    // Keep the on-disk path short enough for node-pty's native modules. The
    // entire image digest is still validated before launch and at the pipe.
    let slot = cache.join(&main_hash[..CACHE_SLOT_HEX]);
    let broker = slot.join(BROKER);
    if let Ok(existing) = LockedExecutable::verify(&broker, &main_hash) {
        LockedBundledSidecar::protect_if_signed(&slot.join(WORKER))?.ok_or_else(invalid)?;
        return Ok((broker, existing));
    }

    // Publish one immutable bundle per Main image, so multiple sessions share the same runtime.
    let temporary = cache.join(format!("staging-{}", hex(&random()?)));
    fs::create_dir(&temporary)?;
    let staged = (|| -> io::Result<()> {
        main.copy_pinned_new(&temporary.join(BROKER), &main_hash)?;
        sidecar.copy_pinned_new(
            &temporary.join(WORKER),
            LockedBundledSidecar::pin().ok_or_else(invalid)?,
        )?;
        let source = installed_sidecar
            .parent()
            .ok_or_else(invalid)?
            .join(PTY_RUNTIME);
        let target = temporary.join(PTY_RUNTIME);
        launch_step(
            "copy-terminal-runtime",
            runtime_entries(&source, |path, directory| {
                let relative = path.strip_prefix(&source).map_err(|_| invalid())?;
                let destination = target.join(relative);
                if directory {
                    fs::create_dir(&destination)?;
                } else {
                    let mut original = LockedExecutable::lock(path)?;
                    let digest = original.sha256()?;
                    original.copy_pinned_new(&destination, &digest)?;
                }
                Ok(())
            }),
        )?;
        match fs::rename(&temporary, &slot) {
            Ok(()) => Ok(()),
            Err(_) if LockedExecutable::verify(&broker, &main_hash).is_ok() => Ok(()),
            Err(error) => Err(error),
        }
    })();
    // This staging path was created by this call and has never been used to launch a process.
    if temporary.exists() {
        let _ = fs::remove_dir_all(&temporary);
    }
    staged?;
    Ok((
        broker.clone(),
        LockedExecutable::verify(&broker, &main_hash)?,
    ))
}

pub(crate) fn admit(app_data: &Path, installed_sidecar: &Path, request: &Value) -> io::Result<()> {
    let direct = independent_workroom_available()?;
    let mut subject = request["subject"].clone();
    let session_id = subject
        .as_object_mut()
        .and_then(|fields| fields.remove("sessionId"))
        .and_then(|id| id.as_str().map(str::to_owned))
        .ok_or_else(invalid)?;
    let owner_id = request["ownerId"].as_str().ok_or_else(invalid)?.to_owned();
    let worker = request["worker"].as_object().ok_or_else(invalid)?;
    if worker.len() != 5
        || !["cwd", "argv", "env", "cols", "rows"]
            .iter()
            .all(|key| worker.contains_key(*key))
    {
        return Err(invalid());
    }
    let proof = json!([
        1,
        owner_id,
        session_id,
        subject["targetId"],
        subject["agent"],
        subject["accountId"],
        subject["createdAt"],
        subject["targetFingerprint"],
        subject["accountFingerprint"],
        subject["launchFingerprint"]
    ]);
    let fingerprint: [u8; 32] = Sha256::digest(serde_json::to_vec(&proof)?).into();
    let record = WorkroomRegistration::new(session_id.clone(), owner_id, fingerprint)?
        .with_subject(subject)?;
    let boot = serde_json::to_vec(&json!({"sessionId":session_id,"worker":worker}))?;
    if boot.len() + 256 > BOOT_LIMIT {
        return Err(invalid());
    }

    let registry = WindowsWorkroomRegistry::open(app_data, true)?;
    if registry.has_reservation(&session_id)? {
        return Err(io::ErrorKind::AlreadyExists.into());
    }
    let (broker, identity) =
        launch_step("stage-runtime", stage_cache(app_data, installed_sidecar))?;
    // Under a Windows Job, Task Scheduler starts the same locked image in its own lifetime.
    // Register before reserving, so a refused scheduler cannot consume a launch reservation.
    let scheduled = if direct {
        None
    } else {
        let nonce = random()?;
        let task = launch_step(
            "register-interactive-task",
            WorkroomTask::register(&broker, &hex(&nonce)),
        )?;
        Some((task, nonce))
    };
    // From here an interrupted launch is recovered only by this immutable reservation.
    launch_step("reserve", registry.reserve(&record))?;
    if let Some((task, nonce)) = scheduled {
        launch_step("start-interactive-task", task.start())?;
        let reply = launch_step(
            "task-bootstrap",
            bootstrap_request(
                &nonce,
                &bootstrap_key(&nonce),
                boot,
                TASK_CONNECT_TIMEOUT,
                |pid| {
                    let peer = open_peer(pid)?;
                    identity.verify_running_image(peer.as_handle())?;
                    identity.verify_running_path(peer.as_handle())?;
                    Ok(peer)
                },
            ),
        )?;
        if reply != b"accepted" {
            return Err(io::ErrorKind::InvalidData.into());
        }
        // The task definition can be removed now. Its running broker stays alive.
        drop(task);
        return Ok(());
    }
    let (process, mut input) = launch_step(
        "start-broker",
        WindowsSidecarProcess::spawn_workroom_broker(&Command::new(&broker), &sink()?, &identity),
    )?;
    if let Err(error) = write_frame(&mut input, &boot, BOOT_LIMIT) {
        let _ = process.kill();
        return Err(error);
    }
    // Release every Main-side handle. Neither Main nor its sidecar owns the broker's lifetime.
    Ok(())
}

pub(crate) fn broker_entry() -> io::Result<()> {
    run_broker(|_| read_frame(&mut io::stdin().lock(), BOOT_LIMIT))
}

pub(crate) fn task_entry(nonce: &str, pid: u32) -> io::Result<()> {
    if pid == 0 || nonce.len() != 64 || !lower_hex(nonce) {
        return Err(invalid());
    }
    let mut id = [0u8; 32];
    for (index, byte) in id.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&nonce[index * 2..index * 2 + 2], 16).map_err(|_| invalid())?;
    }
    run_broker(|digest| {
        let (main, _main_image) = main_peer(pid, digest)?;
        let mut pipe = WindowsWorkroomPipe::bind(id, bootstrap_key(&id))?;
        let mut boot = None;
        pipe.serve_one_verified(
            &main,
            Some(Instant::now() + TASK_CONNECT_TIMEOUT),
            |client| {
                if client != pid {
                    return Err(io::ErrorKind::PermissionDenied.into());
                }
                Ok(())
            },
            |bytes| {
                if !(2..=BOOT_LIMIT).contains(&bytes.len()) {
                    return Err(invalid());
                }
                boot = Some(bytes);
                Ok(b"accepted".to_vec())
            },
        )?;
        boot.ok_or_else(invalid)
    })
}

fn run_broker(read_boot: impl FnOnce(&str) -> io::Result<Vec<u8>>) -> io::Result<()> {
    let image = std::env::current_exe()?;
    let slot = image.parent().ok_or_else(invalid)?;
    let cache = slot.parent().ok_or_else(invalid)?;
    let app_data = cache.parent().ok_or_else(invalid)?;
    let slot_name = slot
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| valid_slot(name))
        .ok_or_else(invalid)?;
    if image.file_name().and_then(|name| name.to_str()) != Some(BROKER)
        || cache.file_name().and_then(|name| name.to_str()) != Some(CACHE)
    {
        return Err(invalid());
    }
    // Hold this cached generation against replacement while any broker uses it.
    let mut identity = LockedExecutable::lock(&image)?;
    let image_digest = identity.sha256()?;
    if !image_digest.starts_with(slot_name) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    identity.verify_running_image(unsafe { BorrowedHandle::borrow_raw(GetCurrentProcess()) })?;
    let boot: Value = serde_json::from_slice(&read_boot(&image_digest)?)?;
    let _broker_image = identity.into_file();
    own(app_data, &slot.join(WORKER), boot)
}

fn wait_for_worker(
    process: &WindowsSidecarProcess,
    input: &mut File,
    output: &mut File,
    boot: &[u8],
    owner_id: &str,
) -> io::Result<()> {
    let ready = event()?;
    let cancel = ready.try_clone()?;
    let worker = process.private_peer_handle()?;
    let watchdog = std::thread::Builder::new()
        .name("agentstoz-workroom-start-deadline".into())
        .spawn(move || {
            if unsafe { WaitForSingleObject(cancel.as_raw_handle(), WORKER_START_TIMEOUT_MS) }
                == WAIT_TIMEOUT
            {
                // This is the unconfirmed child launched for this reservation, held by process
                // handle. A hung bootstrap cannot wait indefinitely or affect another worker.
                unsafe {
                    TerminateProcess(worker.as_raw_handle(), 1);
                }
                return true;
            }
            false
        })?;
    let receipt = (|| -> io::Result<()> {
        write_frame(input, boot, BOOT_LIMIT)?;
        let reply: Value = serde_json::from_slice(&read_frame(output, MAX_REPLY)?)?;
        if reply
            != json!({"protocol":"workroom-pty-owner-v1","ownerId":owner_id,"ready":true,"pid":process.id()})
        {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(())
    })();
    unsafe {
        SetEvent(ready.as_raw_handle());
    }
    if watchdog
        .join()
        .map_err(|_| io::Error::other("Workroom startup watchdog stopped"))?
    {
        return Err(io::ErrorKind::TimedOut.into());
    }
    receipt
}

fn own(app_data: &Path, sidecar: &Path, boot: Value) -> io::Result<()> {
    let session_id = boot["sessionId"].as_str().ok_or_else(invalid)?;
    let registry = WindowsWorkroomRegistry::open(app_data, false)?;
    let record = registry.registration(session_id)?;
    let subject = record.subject().ok_or_else(invalid)?;
    let owner_id = subject["ownerId"].as_str().ok_or_else(invalid)?.to_owned();
    let mut worker = boot["worker"].clone();
    worker["ownerId"] = json!(owner_id);
    worker["requireController"] = json!(true);
    worker["sessionFingerprint"] = json!(record.fingerprint_hex());
    let worker_boot = serde_json::to_vec(&worker)?;
    let id = random()?;
    let key = random()?;
    let mut server = WindowsWorkroomPipe::bind(id, key)?;
    let runtime = sidecar.parent().ok_or_else(invalid)?.join(PTY_RUNTIME);
    let locked_runtime = lock_runtime(&runtime)?;
    let identity = LockedBundledSidecar::protect_if_signed(sidecar)?.ok_or_else(invalid)?;
    registry.claim_launch(&record)?;
    let (process, mut input, mut output) =
        WindowsSidecarProcess::spawn_workroom_worker(&Command::new(sidecar), &sink()?, identity)?;
    let worker_exit = match process.private_peer_handle() {
        Ok(handle) => handle,
        Err(error) => {
            let _ = process.kill();
            return Err(error);
        }
    };
    if let Err(error) = wait_for_worker(&process, &mut input, &mut output, &worker_boot, &owner_id)
    {
        let _ = process.kill();
        return Err(error);
    }

    // The exact runtime files stay guarded; the Workroom must not keep the
    // application's writable parent directories locked for the session lifetime.
    let _runtime_files: Vec<_> = locked_runtime
        .into_iter()
        .map(LockedExecutable::into_file)
        .collect();

    let terminal = std::thread::Builder::new().name("agentstoz-workroom-owner".into()).spawn(move || {
        loop {
            let mut worker_gone = false;
            let result = server.serve_one(&worker_exit, |request| {
                let reply = write_frame(&mut input, &request, MAX_REQUEST).and_then(|()| read_frame(&mut output, MAX_REPLY));
                worker_gone = reply.is_err();
                reply
            });
            if worker_gone || matches!(result, Err(error) if matches!(error.kind(),io::ErrorKind::BrokenPipe|io::ErrorKind::Interrupted)) {
                // A client may also close its own exchange. Only stop if the worker closed its
                // streams or its process handle has become signalled.
                use windows_sys::Win32::Foundation::WAIT_OBJECT_0;
                if worker_gone || unsafe { WaitForSingleObject(worker_exit.as_raw_handle(), 0) } == WAIT_OBJECT_0 {
                    break;
                }
            }
        }
    });
    let terminal = match terminal {
        Ok(terminal) => terminal,
        Err(error) => {
            let _ = process.kill();
            return Err(error);
        }
    };
    let published = registry.publish(&record, id, key, std::process::id());
    drop(registry);
    if published.is_err() {
        let _ = process.kill();
    }
    let _ = terminal.join();
    published
}
