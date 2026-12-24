//! Overlapped I/O shared by the Windows component and Main pipes.
use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::ptr::{null, null_mut};
use std::time::Instant;

use windows_sys::Win32::Foundation::{GetLastError, ERROR_IO_PENDING, WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows_sys::Win32::Storage::FileSystem::{ReadFile, WriteFile};
use windows_sys::Win32::System::Threading::{CreateEventW, WaitForMultipleObjects};
use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};

pub fn event() -> io::Result<OwnedHandle> {
    let event = unsafe { CreateEventW(null(), 1, 0, null()) };
    if event.is_null() {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { OwnedHandle::from_raw_handle(event) })
}

pub fn transfer(
    pipe: &OwnedHandle,
    cancel_on: &OwnedHandle,
    bytes: &mut [u8],
    writing: bool,
    deadline: Option<Instant>,
) -> io::Result<()> {
    let mut offset = 0;
    while offset < bytes.len() {
        if deadline.is_some_and(|deadline| Instant::now() >= deadline) {
            return Err(io::ErrorKind::TimedOut.into());
        }
        let event = event()?;
        let mut operation = OVERLAPPED {
            hEvent: event.as_raw_handle(),
            ..Default::default()
        };
        let raw_pipe = pipe.as_raw_handle();
        let bytes = &mut bytes[offset..];
        let started = unsafe {
            if writing {
                WriteFile(
                    raw_pipe,
                    bytes.as_ptr(),
                    bytes.len() as u32,
                    null_mut(),
                    &mut operation,
                )
            } else {
                ReadFile(
                    raw_pipe,
                    bytes.as_mut_ptr(),
                    bytes.len() as u32,
                    null_mut(),
                    &mut operation,
                )
            }
        };
        if started == 0 && unsafe { GetLastError() } != ERROR_IO_PENDING {
            return Err(io::Error::last_os_error());
        }
        let count = unsafe { complete(pipe, cancel_on, &operation, deadline) }? as usize;
        if count == 0 || count > bytes.len() {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        offset += count;
    }
    Ok(())
}

/// Waits for an overlapped operation and drains it on cancellation.
///
/// # Safety
/// The operation must have been started on this pipe and its event and buffer
/// must remain valid until this call returns.
pub unsafe fn complete(
    pipe: &OwnedHandle,
    cancel_on: &OwnedHandle,
    operation: &OVERLAPPED,
    deadline: Option<Instant>,
) -> io::Result<u32> {
    // A stable process handle or stop event wins over a simultaneous I/O completion.
    let handles = [cancel_on.as_raw_handle(), operation.hEvent];
    let timeout = deadline.map_or(u32::MAX, |deadline| {
        deadline
            .saturating_duration_since(Instant::now())
            .as_millis()
            .min(u128::from(u32::MAX - 1)) as u32
    });
    let result = unsafe { WaitForMultipleObjects(2, handles.as_ptr(), 0, timeout) };
    let raw_pipe = pipe.as_raw_handle();
    let mut count = 0;
    if result != WAIT_OBJECT_0 + 1 {
        let error = match result {
            WAIT_OBJECT_0 => io::ErrorKind::BrokenPipe.into(),
            WAIT_TIMEOUT => io::ErrorKind::TimedOut.into(),
            _ => io::Error::last_os_error(),
        };
        // Drain the operation before its stack record, event or buffer can be dropped.
        unsafe {
            CancelIoEx(raw_pipe, operation);
            GetOverlappedResult(raw_pipe, operation, &mut count, 1);
        }
        return Err(error);
    }
    if unsafe { GetOverlappedResult(raw_pipe, operation, &mut count, 0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(count)
}
