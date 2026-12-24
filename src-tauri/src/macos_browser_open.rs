use std::{
    collections::VecDeque,
    process::{Command, Stdio},
    sync::{Condvar, Mutex},
    thread,
    time::{Duration, Instant},
};

use objc2::rc::autoreleasepool;
use objc2_app_kit::NSRunningApplication;
use objc2_foundation::NSString;

const STARTUP_TIMEOUT: Duration = Duration::from_secs(25);
const STARTUP_GRACE: Duration = Duration::from_millis(750);
const OPEN_QUEUE_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_OPEN_REQUESTS: usize = 4;
const OPEN_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum OpenError {
    Failed,
    Unconfirmed,
}

pub(crate) fn open(args: &[&str]) -> Result<(), OpenError> {
    let mut command = Command::new("/usr/bin/open");
    command.args(args);
    await_open(command, OPEN_TIMEOUT)
}

fn await_open(mut command: Command, timeout: Duration) -> Result<(), OpenError> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| OpenError::Failed)?;
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(_)) => return Err(OpenError::Failed),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(50)),
            _ => {
                // Launch Services may still deliver the URL. Reap the helper as it exits; do not stop or retry it.
                crate::reap_detached(child);
                return Err(OpenError::Unconfirmed);
            }
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum QueueError {
    Full,
    Expired,
}

pub(crate) struct OpenQueue {
    state: Mutex<QueueState>,
    finished: Condvar,
}

struct QueueState {
    active: bool,
    waiting: VecDeque<u64>,
    next_ticket: u64,
}

impl OpenQueue {
    pub(crate) const fn new() -> Self {
        Self {
            state: Mutex::new(QueueState {
                active: false,
                waiting: VecDeque::new(),
                next_ticket: 0,
            }),
            finished: Condvar::new(),
        }
    }

    pub(crate) fn acquire(&self) -> Result<OpenRequest<'_>, QueueError> {
        self.acquire_for(OPEN_QUEUE_TIMEOUT)
    }

    fn acquire_for(&self, timeout: Duration) -> Result<OpenRequest<'_>, QueueError> {
        let mut state = self.state.lock().map_err(|_| QueueError::Full)?;
        if !state.active && state.waiting.is_empty() {
            state.active = true;
            return Ok(OpenRequest(self));
        }
        if usize::from(state.active) + state.waiting.len() >= MAX_OPEN_REQUESTS {
            return Err(QueueError::Full);
        }
        let ticket = state.next_ticket;
        state.next_ticket = state.next_ticket.wrapping_add(1);
        state.waiting.push_back(ticket);
        let queued_at = Instant::now();
        let (mut state, waited) = self
            .finished
            .wait_timeout_while(state, timeout, |state| {
                state.active || state.waiting.front() != Some(&ticket)
            })
            .map_err(|_| QueueError::Full)?;
        if waited.timed_out() || queued_at.elapsed() >= timeout {
            state.waiting.retain(|queued| *queued != ticket);
            self.finished.notify_all();
            return Err(QueueError::Expired);
        }
        state.waiting.pop_front();
        state.active = true;
        Ok(OpenRequest(self))
    }
}

pub(crate) struct OpenRequest<'a>(&'a OpenQueue);

impl Drop for OpenRequest<'_> {
    fn drop(&mut self) {
        if let Ok(mut state) = self.0.state.lock() {
            state.active = false;
            // The condition variable does not promise to wake the first ticket.
            self.0.finished.notify_all();
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum LaunchState {
    Stopped,
    Starting,
    Running,
}

pub(crate) fn launch_state(bundle_id: &str) -> LaunchState {
    autoreleasepool(|_| {
        let mut state = LaunchState::Stopped;
        for app in NSRunningApplication::runningApplicationsWithBundleIdentifier(
            &NSString::from_str(bundle_id),
        )
        .to_vec()
        {
            if app.isTerminated() {
                continue;
            }
            if app.isFinishedLaunching() {
                return LaunchState::Running;
            }
            state = LaunchState::Starting;
        }
        state
    })
}

pub(crate) fn wait_until_running(
    state: &dyn Fn() -> LaunchState,
    wait_for_appearance: bool,
) -> bool {
    let deadline = Instant::now() + STARTUP_TIMEOUT;
    let mut observed_process = !wait_for_appearance;
    loop {
        match state() {
            LaunchState::Running => {
                // AppKit can mark a browser ready before its process handles URL events.
                thread::sleep(STARTUP_GRACE);
                return state() == LaunchState::Running;
            }
            LaunchState::Starting => observed_process = true,
            LaunchState::Stopped if observed_process => return false,
            LaunchState::Stopped => {}
        }
        if Instant::now() >= deadline {
            return false;
        }
        thread::sleep(Duration::from_millis(100));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, time::SystemTime};

    #[test]
    fn four_requests_run_in_order_and_the_next_is_refused() {
        let queue = OpenQueue::new();
        let first = queue.acquire().unwrap();
        thread::scope(|scope| {
            let (enter, entered) = std::sync::mpsc::channel();
            let mut queued_in_order = true;
            for index in 1..MAX_OPEN_REQUESTS {
                let shared_queue = &queue;
                let enter = enter.clone();
                scope.spawn(move || {
                    let _request = shared_queue.acquire().unwrap();
                    enter.send(index).unwrap();
                });
                let deadline = Instant::now() + Duration::from_secs(2);
                while queue.state.lock().unwrap().waiting.len() < index && Instant::now() < deadline
                {
                    thread::yield_now();
                }
                queued_in_order &= queue.state.lock().unwrap().waiting.len() == index;
            }
            let refused = queue.acquire_for(Duration::from_millis(1)).err();
            drop(first);
            assert!(queued_in_order);
            assert_eq!(refused, Some(QueueError::Full));
            for index in 1..MAX_OPEN_REQUESTS {
                assert_eq!(entered.recv_timeout(Duration::from_secs(2)).unwrap(), index);
            }
        });
        assert!(queue.acquire().is_ok());
    }

    #[test]
    fn a_wait_that_expires_leaves_no_request_to_run_late() {
        let queue = OpenQueue::new();
        let first = queue.acquire().unwrap();
        assert_eq!(
            queue.acquire_for(Duration::from_millis(25)).err(),
            Some(QueueError::Expired)
        );
        assert!(queue.state.lock().unwrap().waiting.is_empty());
        drop(first);
        assert!(queue.acquire().is_ok());
    }

    #[test]
    fn a_launcher_refusal_and_acknowledgment_have_different_results() {
        let mut refuses = Command::new("/bin/sh");
        refuses.args(["-c", "exit 1"]);
        assert_eq!(await_open(refuses, OPEN_TIMEOUT), Err(OpenError::Failed));
        let mut accepts = Command::new("/bin/sh");
        accepts.args(["-c", "exit 0"]);
        assert_eq!(await_open(accepts, OPEN_TIMEOUT), Ok(()));
    }

    #[test]
    fn a_late_launcher_has_an_unconfirmed_receipt_and_finishes_once() {
        let nonce = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let folder =
            std::env::temp_dir().join(format!("atz-browser-open-{}-{nonce}", std::process::id()));
        fs::create_dir(&folder).unwrap();
        let mut command = Command::new("/bin/sh");
        command.current_dir(&folder).args([
            "-c",
            "for n in 1 2 3 4 5 6 7 8 9 10; do [ -f release ] && { echo delivered >> effect; exit 0; }; sleep 0.1; done",
        ]);
        let verdict = await_open(command, Duration::ZERO);
        fs::write(folder.join("release"), "").unwrap();
        let deadline = Instant::now() + Duration::from_secs(2);
        let contents = loop {
            let observed = fs::read_to_string(folder.join("effect")).unwrap_or_default();
            if !observed.is_empty() || Instant::now() >= deadline {
                break observed;
            }
            thread::sleep(Duration::from_millis(20));
        };
        fs::remove_dir_all(&folder).unwrap();
        assert_eq!(verdict, Err(OpenError::Unconfirmed));
        assert_eq!(contents, "delivered\n");
    }
}
