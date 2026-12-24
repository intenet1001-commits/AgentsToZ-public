//! Dock badge: how many of this Mac's Workroom sessions are waiting on a question. It is the same set as the main
//! window's 「응답 필요 N」 button and ⌘J (`workroomAttentionCounts(...).waiting`, activity state `needs-answer`).
//!
//! The app process counts it, not the page. The main window's activity loop pauses while its page is hidden: closing
//! the main window only hides it, and WebKit treats a fully covered window as hidden and later suspends it. That is
//! exactly when the Dock is looked at. So this thread asks the sidecar for one `{operation:'activity', waitMs:0}`
//! snapshot every few seconds over the existing authenticated local route. It adds no sidecar route and no DTO key.
//!
//! Unknown is not zero. While the sidecar does not answer, the badge keeps its number for a short while and then
//! clears, so a stale count does not stay on the Dock.
//!
//! The Dock write is checked, not cached (journey ⑦, 2026-12-07). A count once written could later go missing from
//! the Dock while 「응답 필요 1」 stayed on screen, and the old loop never wrote it again because its own cached value
//! had not changed. `set_badge_count` returning Ok only meant «queued to the main thread». Now each check reads
//! `NSApp.dockTile.badgeLabel` on the main thread, writes only when it differs from the wanted label, and reads it
//! back. A label changed by someone else is written back at the next check and noted in the log.
//!
//! Release builds keep no Rust log, so state changes go to the sidecar's log file (`logs/api-sidecar.log`), the same
//! shared file the computer-use link uses. A line carries a fixed failure word, never error text, the capability, the
//! answer body or a session id.

use std::time::Duration;

/// How often the sidecar is asked. The window's own 「응답 필요 N」 is instant; the Dock may trail it by this much.
pub(crate) const PERIOD: Duration = Duration::from_secs(10);
/// Consecutive unanswered checks after which the badge clears (about 30 s).
pub(crate) const CLEAR_AFTER_FAILURES: u32 = 3;
/// How long the badge thread waits for the main thread to run one Dock write. A busy main thread costs one check,
/// never a stuck badge thread.
pub(crate) const MAIN_THREAD_WAIT: Duration = Duration::from_secs(2);
const TERMINALS_PATH: &str = "/api/agent-runtime/terminals";
const LOG_PREFIX: &str = "[attention-badge]";

/// Why one check did not end with the wanted badge on the Dock. Only the kind is kept: the error text can carry
/// paths or answer fragments, and none of it belongs in a log line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BadgeFailure {
    /// The app has no agent-runtime capability to ask with.
    NoCapability,
    /// The local API could not be reached, or the connection ended early.
    Connect,
    /// The local API did not prove it is this installed app's sidecar.
    Proof,
    /// The local API did not answer in time.
    Timeout,
    /// The local API answered with this non-2xx status.
    Status(u16),
    /// The answer was not a usable activity snapshot.
    Malformed,
    /// The main thread did not run the Dock write in time (or could not be asked).
    MainThreadTimeout,
    /// The Dock label read back after the write is not the wanted one.
    NotApplied,
}

impl BadgeFailure {
    /// The word a log line carries for this failure.
    pub(crate) fn code(self) -> String {
        match self {
            BadgeFailure::NoCapability => "no-capability".into(),
            BadgeFailure::Connect => "connect".into(),
            BadgeFailure::Proof => "proof".into(),
            BadgeFailure::Timeout => "timeout".into(),
            BadgeFailure::Status(status) => format!("status-{status}"),
            BadgeFailure::Malformed => "malformed".into(),
            BadgeFailure::MainThreadTimeout => "main-thread-timeout".into(),
            BadgeFailure::NotApplied => "not-applied".into(),
        }
    }
}

/// Sorts an `authenticated_agent_runtime_request` error into a failure kind without keeping its text.
/// The proof and timeout texts are matched exactly and the connect text by its shared prefix. An answer that ended
/// early, or a bare I/O error (reset, broken pipe), is a connection problem. Any other local-API or agent-runtime
/// text is about the shape of the request or answer.
pub(crate) fn classify_request_error(error: &str) -> BadgeFailure {
    let windows = cfg!(target_os = "windows");
    if [false, true].iter().any(|&source_run| error == crate::agent_runtime_proof_failure_text(source_run, windows)) {
        BadgeFailure::Proof
    } else if error == crate::LOCAL_API_TIMEOUT {
        BadgeFailure::Timeout
    } else if error.starts_with(crate::LOCAL_API_CONNECT_FAILURE)
        || error.contains("중간에 종료")
        || !(error.contains("로컬 API") || error.contains("에이전트 런타임"))
    {
        BadgeFailure::Connect
    } else {
        BadgeFailure::Malformed
    }
}

/// The snapshot request: no cursor and no hold, so the sidecar answers at once with every session's current state.
pub(crate) fn snapshot_request() -> serde_json::Value {
    serde_json::json!({"operation": "activity", "waitMs": 0})
}

/// The number of sessions waiting on a question in one `{status, body}` answer of the authenticated local route.
pub(crate) fn waiting_sessions(answer: &serde_json::Value) -> Result<i64, BadgeFailure> {
    let status = answer.get("status").and_then(serde_json::Value::as_u64).ok_or(BadgeFailure::Malformed)?;
    if !(200..300).contains(&status) {
        return Err(BadgeFailure::Status(u16::try_from(status).unwrap_or(u16::MAX)));
    }
    let sessions = answer
        .get("body")
        .and_then(|body| body.get("activity"))
        .and_then(|activity| activity.get("sessions"))
        .and_then(serde_json::Value::as_array)
        .ok_or(BadgeFailure::Malformed)?;
    let waiting = sessions
        .iter()
        .filter(|session| session.get("state").and_then(serde_json::Value::as_str) == Some("needs-answer"))
        .count();
    i64::try_from(waiting).map_err(|_| BadgeFailure::Malformed)
}

/// What the Dock should do after one check.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum BadgeStep {
    /// Show this badge (`None` removes it).
    Show(Option<i64>),
    /// The check failed but not long enough to clear: leave the Dock as it is.
    Keep,
}

/// One check's result → what to show. A count of 0 removes the badge; repeated failures clear it.
pub(crate) fn next_badge(count: Option<i64>, failures: &mut u32) -> BadgeStep {
    match count {
        Some(waiting) => {
            *failures = 0;
            BadgeStep::Show((waiting > 0).then_some(waiting))
        }
        None => {
            *failures = failures.saturating_add(1);
            if *failures >= CLEAR_AFTER_FAILURES { BadgeStep::Show(None) } else { BadgeStep::Keep }
        }
    }
}

/// The Dock label for a badge: the count as digits, the same text `set_badge_count` used; `None` is no label.
pub(crate) fn badge_label(count: Option<i64>) -> Option<String> {
    count.map(|count| count.to_string())
}

/// What one checked write does.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct BadgeAction {
    /// `Some(label)` writes that label (`Some(None)` removes the badge); `None` leaves the Dock as it is.
    pub(crate) write: Option<Option<String>>,
    /// The Dock's label is not the one this thread last wrote: something else changed it.
    pub(crate) external_clear: bool,
}

/// Writes whenever the Dock's actual label differs from the wanted one — never because of a cached value.
pub(crate) fn badge_action(desired: Option<i64>, last_written: Option<String>, actual: Option<String>) -> BadgeAction {
    let wanted = badge_label(desired);
    BadgeAction { external_clear: actual != last_written, write: (actual != wanted).then_some(wanted) }
}

/// One checked write as the main thread sees it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct DockRead {
    pub(crate) before: Option<String>,
    pub(crate) after: Option<String>,
    pub(crate) external_clear: bool,
}

/// Reads the label, writes it only when it differs from the wanted one, and reads it back. `last_written` is `None`
/// when the last write's result is unknown (first check, or the main thread did not answer): nothing to compare to.
pub(crate) fn checked_write(
    desired: Option<i64>,
    last_written: Option<Option<String>>,
    read: impl Fn() -> Option<String>,
    set: impl FnOnce(Option<&str>),
) -> DockRead {
    let before = read();
    let last = last_written.unwrap_or_else(|| before.clone());
    let action = badge_action(desired, last, before.clone());
    if let Some(label) = &action.write {
        set(label.as_deref());
    }
    DockRead { after: read(), before, external_clear: action.external_clear }
}

/// What the badge thread remembers between checks.
#[derive(Debug, Default)]
pub(crate) struct BadgeState {
    failures: u32,
    /// The label read back after this thread's last write; `None` while that is unknown.
    last_written: Option<Option<String>>,
    /// The failure the log last reported, until a check succeeds.
    failing: Option<BadgeFailure>,
    /// How many checks found the label changed by someone else.
    outside_changes: u64,
}

/// One check: the sidecar's count (or why it is unknown) and the Dock write → the log events, without time stamps.
/// Only changes are logged: the first failure of a kind, a different kind, the recovery, and a label changed outside
/// the app (1st, 2nd, 4th, 8th … time, so a fight over the label cannot flood the log).
pub(crate) fn check(
    state: &mut BadgeState,
    count: Result<i64, BadgeFailure>,
    dock: impl FnOnce(Option<i64>, Option<Option<String>>) -> Result<DockRead, BadgeFailure>,
) -> Vec<String> {
    let mut events = Vec::new();
    let step = next_badge(count.as_ref().ok().copied(), &mut state.failures);
    let mut outcome = count.map(|_| ());
    if let BadgeStep::Show(desired) = step {
        match dock(desired, state.last_written.clone()) {
            Ok(read) => {
                if read.external_clear {
                    state.outside_changes = state.outside_changes.saturating_add(1);
                    if state.outside_changes.is_power_of_two() {
                        let last = state.last_written.clone().flatten();
                        events.push(format!(
                            "dock label changed outside the app ({} times): showed {}, last written {}",
                            state.outside_changes,
                            label_for_log(&read.before),
                            label_for_log(&last),
                        ));
                    }
                }
                if read.after != badge_label(desired) {
                    outcome = outcome.and(Err(BadgeFailure::NotApplied));
                }
                state.last_written = Some(read.after);
            }
            Err(failure) => {
                state.last_written = None;
                outcome = outcome.and(Err(failure));
            }
        }
    }
    match (state.failing, outcome) {
        (None, Err(failure)) => events.push(format!("failing: {}", failure.code())),
        (Some(was), Err(failure)) if was != failure => events.push(format!("failing: {} (was {})", failure.code(), was.code())),
        (Some(was), Ok(())) => events.push(format!("recovered (was {})", was.code())),
        _ => {}
    }
    state.failing = outcome.err();
    events
}

/// A Dock label as a log line may show it: no label, a count, or «other» for anything this app would not write.
fn label_for_log(label: &Option<String>) -> String {
    match label.as_deref() {
        None => "none".into(),
        Some(text) if (1..=6).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_digit() || byte == b'+') => text.into(),
        Some(_) => "other".into(),
    }
}

/// One log line. `now` is an RFC 3339 time.
#[cfg(test)]
pub(crate) fn log_line(now: &str, event: &str) -> String {
    prefixed_log_line(LOG_PREFIX, now, event)
}

/// One log line of an app-process thread that writes into the sidecar's log (this one, src/mac_notify.rs).
pub(crate) fn prefixed_log_line(prefix: &str, now: &str, event: &str) -> String {
    format!("{prefix} {now} {event}\n")
}

fn record(events: &[String]) {
    append_sidecar_log(LOG_PREFIX, events);
}

/// Appends events to the sidecar's log file, one short append-mode write each, so a line lands whole after whatever
/// the sidecar wrote last. A failure only loses the line.
pub(crate) fn append_sidecar_log(prefix: &str, events: &[String]) {
    use std::io::Write;
    if events.is_empty() {
        return;
    }
    let Ok(data) = crate::legacy_app_data_dir() else { return };
    let logs = data.join("logs");
    if std::fs::create_dir_all(&logs).is_err() {
        return;
    }
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(logs.join("api-sidecar.log")) {
        for event in events {
            let _ = file.write_all(prefixed_log_line(prefix, &now, event).as_bytes());
        }
    }
}

/// Starts the badge thread. macOS only: Windows has no Dock badge (`set_badge_count` is unsupported there).
#[cfg(target_os = "macos")]
pub(crate) fn spawn(app: tauri::AppHandle) {
    use tauri::Manager;
    let started = std::thread::Builder::new().name("attention-badge".into()).spawn(move || {
        record(&[format!("started (every {} s)", PERIOD.as_secs())]);
        let mut state = BadgeState::default();
        loop {
            std::thread::sleep(PERIOD);
            let capability = app
                .state::<crate::AppState>()
                .agent_runtime_capability
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .clone();
            let count = match capability {
                None => Err(BadgeFailure::NoCapability),
                Some(capability) => crate::authenticated_agent_runtime_request(
                    &capability,
                    TERMINALS_PATH,
                    "POST",
                    Some(snapshot_request()),
                )
                .map_err(|error| classify_request_error(&error))
                .and_then(|answer| waiting_sessions(&answer)),
            };
            let events = check(&mut state, count, |desired, last_written| {
                write_on_main_thread(&app, desired, last_written)
            });
            record(&events);
        }
    });
    if started.is_err() {
        record(&["could not start".to_string()]);
    }
}

/// Runs one checked write on the main thread (AppKit's Dock tile is main-thread only) and waits at most
/// `MAIN_THREAD_WAIT` for what it read. A write that runs later still lands; the next check reads the Dock again.
#[cfg(target_os = "macos")]
fn write_on_main_thread(
    app: &tauri::AppHandle,
    desired: Option<i64>,
    last_written: Option<Option<String>>,
) -> Result<DockRead, BadgeFailure> {
    let (sender, receiver) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = sender.send(dock_tile_write(desired, last_written));
    })
    .map_err(|_| BadgeFailure::MainThreadTimeout)?;
    receiver.recv_timeout(MAIN_THREAD_WAIT).ok().flatten().ok_or(BadgeFailure::MainThreadTimeout)
}

/// `NSApp.dockTile.badgeLabel`: read, set only if different, read back. `None` off the main thread.
#[cfg(target_os = "macos")]
fn dock_tile_write(desired: Option<i64>, last_written: Option<Option<String>>) -> Option<DockRead> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSApp;
    use objc2_foundation::NSString;
    let tile = NSApp(MainThreadMarker::new()?).dockTile();
    Some(checked_write(
        desired,
        last_written,
        || tile.badgeLabel().map(|label| label.to_string()),
        |label| tile.setBadgeLabel(label.map(NSString::from_str).as_deref()),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::cell::RefCell;

    fn answer(status: u64, states: &[&str]) -> serde_json::Value {
        let sessions: Vec<_> = states.iter().enumerate().map(|(i, state)| json!({"sessionId": format!("session-{i:08}"), "state": state})).collect();
        json!({"status": status, "body": {"activity": {"bootId": "00000000-0000-0000-0000-000000000000", "cursor": 3, "reset": true, "sessions": sessions, "events": []}}})
    }

    /// A Dock tile: what it shows, how many writes reached it, and whether it takes them.
    struct Tile {
        label: RefCell<Option<String>>,
        writes: RefCell<Vec<Option<String>>>,
        takes_writes: bool,
    }
    impl Tile {
        fn new(label: Option<&str>) -> Self {
            Tile { label: RefCell::new(label.map(str::to_string)), writes: RefCell::new(Vec::new()), takes_writes: true }
        }
        fn dock(&self) -> impl FnOnce(Option<i64>, Option<Option<String>>) -> Result<DockRead, BadgeFailure> + '_ {
            move |desired, last| {
                Ok(checked_write(desired, last, || self.label.borrow().clone(), |label| {
                    self.writes.borrow_mut().push(label.map(str::to_string));
                    if self.takes_writes {
                        *self.label.borrow_mut() = label.map(str::to_string);
                    }
                }))
            }
        }
        fn clear_from_outside(&self) {
            *self.label.borrow_mut() = None;
        }
    }

    #[test]
    fn counts_only_sessions_waiting_on_a_question() {
        let states = ["needs-answer", "working", "turn-finished", "needs-answer", "idle", "exited", "starting"];
        assert_eq!(waiting_sessions(&answer(200, &states)), Ok(2));
        assert_eq!(waiting_sessions(&answer(200, &[])), Ok(0));
    }

    #[test]
    fn a_refused_or_malformed_answer_is_unknown_not_zero() {
        assert_eq!(waiting_sessions(&answer(403, &["needs-answer"])), Err(BadgeFailure::Status(403)));
        assert_eq!(waiting_sessions(&answer(503, &[])), Err(BadgeFailure::Status(503)));
        assert_eq!(waiting_sessions(&json!({"status": 200, "body": {"sessions": []}})), Err(BadgeFailure::Malformed));
        assert_eq!(waiting_sessions(&json!({"status": 200, "body": {"activity": {"sessions": "x"}}})), Err(BadgeFailure::Malformed));
        assert_eq!(waiting_sessions(&json!({"body": {"activity": {"sessions": []}}})), Err(BadgeFailure::Malformed));
    }

    #[test]
    fn zero_removes_the_badge_and_failures_clear_it_only_after_a_while() {
        let mut failures = 0;
        assert_eq!(next_badge(Some(2), &mut failures), BadgeStep::Show(Some(2)));
        assert_eq!(next_badge(Some(0), &mut failures), BadgeStep::Show(None));
        assert_eq!(next_badge(None, &mut failures), BadgeStep::Keep);
        assert_eq!(next_badge(None, &mut failures), BadgeStep::Keep);
        assert_eq!(next_badge(None, &mut failures), BadgeStep::Show(None));
        assert_eq!(next_badge(Some(1), &mut failures), BadgeStep::Show(Some(1)));
        assert_eq!(failures, 0, "an answer resets the failure count");
        assert_eq!(next_badge(None, &mut failures), BadgeStep::Keep);
    }

    #[test]
    fn the_snapshot_request_is_one_the_sidecar_accepts() {
        // The sidecar's strict checker (`normalizeWorkroomActivityRequest`) allows only operation, requestId, after and
        // waitMs for 'activity'. Keep this body inside that set.
        let body = snapshot_request();
        assert_eq!(body["waitMs"], json!(0), "a held request would stall the badge thread");
        let keys: Vec<_> = body.as_object().unwrap().keys().cloned().collect();
        assert!(keys.iter().all(|key| ["operation", "requestId", "after", "waitMs"].contains(&key.as_str())));
        assert!(crate::is_allowed_agent_runtime_route("POST", TERMINALS_PATH));
    }

    #[test]
    fn request_errors_are_sorted_by_kind_from_the_texts_the_request_produces() {
        use std::io::{Error, ErrorKind};
        let timeout = crate::local_api_read_error(Error::from(ErrorKind::WouldBlock));
        assert_eq!(classify_request_error(&timeout), BadgeFailure::Timeout);
        assert_eq!(classify_request_error(&crate::local_api_read_error(Error::from(ErrorKind::TimedOut))), BadgeFailure::Timeout);
        let reset = crate::local_api_read_error(Error::from(ErrorKind::ConnectionReset));
        assert_eq!(classify_request_error(&reset), BadgeFailure::Connect);
        let refused = format!("{}: {}", crate::LOCAL_API_CONNECT_FAILURE, Error::from(ErrorKind::ConnectionRefused));
        assert_eq!(classify_request_error(&refused), BadgeFailure::Connect);
        assert_eq!(classify_request_error("Broken pipe (os error 32)"), BadgeFailure::Connect);
        let read = |bytes: &[u8]| crate::read_local_api_json_response(&mut &bytes[..], 1024).err().unwrap();
        assert_eq!(classify_request_error(&read(b"")), BadgeFailure::Connect, "a sidecar that dies mid-answer is a connection problem");
        assert_eq!(classify_request_error(&read(b"HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\n{\"a\"")), BadgeFailure::Connect);
        assert_eq!(classify_request_error(&read(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n")), BadgeFailure::Malformed);
        assert_eq!(classify_request_error(&read(b"HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\n{a}")), BadgeFailure::Malformed);
        assert_eq!(classify_request_error(&read(b"nonsense\r\n\r\n")), BadgeFailure::Malformed);
        for source_run in [false, true] {
            let proof = crate::agent_runtime_proof_failure_text(source_run, cfg!(target_os = "windows"));
            assert_eq!(classify_request_error(&proof), BadgeFailure::Proof);
        }
    }

    #[test]
    fn failure_words_are_fixed_and_carry_no_text() {
        let all = [
            BadgeFailure::NoCapability,
            BadgeFailure::Connect,
            BadgeFailure::Proof,
            BadgeFailure::Timeout,
            BadgeFailure::Status(403),
            BadgeFailure::Malformed,
            BadgeFailure::MainThreadTimeout,
            BadgeFailure::NotApplied,
        ];
        let codes: Vec<_> = all.iter().map(|failure| failure.code()).collect();
        assert_eq!(codes, ["no-capability", "connect", "proof", "timeout", "status-403", "malformed", "main-thread-timeout", "not-applied"]);
    }

    #[test]
    fn the_write_follows_what_the_dock_shows_not_a_cached_value() {
        let action = |desired, last: Option<&str>, actual: Option<&str>| {
            badge_action(desired, last.map(str::to_string), actual.map(str::to_string))
        };
        // The count stayed 2, the Dock lost the label: write it again and note who changed it.
        assert_eq!(action(Some(2), Some("2"), None), BadgeAction { write: Some(Some("2".into())), external_clear: true });
        assert_eq!(action(Some(2), Some("2"), Some("2")), BadgeAction { write: None, external_clear: false });
        assert_eq!(action(Some(3), Some("2"), Some("2")), BadgeAction { write: Some(Some("3".into())), external_clear: false });
        assert_eq!(action(None, Some("1"), Some("1")), BadgeAction { write: Some(None), external_clear: false });
        assert_eq!(action(None, None, None), BadgeAction { write: None, external_clear: false });
        // Someone else put a label up: take it down and note it.
        assert_eq!(action(None, None, Some("7")), BadgeAction { write: Some(None), external_clear: true });
        // Someone else already wrote the wanted label: nothing to write, but it was still changed outside.
        assert_eq!(action(Some(4), Some("3"), Some("4")), BadgeAction { write: None, external_clear: true });
    }

    #[test]
    fn a_label_removed_outside_the_app_is_written_back_while_the_count_stays() {
        let tile = Tile::new(None);
        let mut state = BadgeState::default();
        assert!(check(&mut state, Ok(2), tile.dock()).is_empty());
        assert_eq!(*tile.label.borrow(), Some("2".to_string()));
        assert!(check(&mut state, Ok(2), tile.dock()).is_empty());
        assert_eq!(tile.writes.borrow().len(), 1, "a label already on the Dock is not written again");

        tile.clear_from_outside();
        let events = check(&mut state, Ok(2), tile.dock());
        assert_eq!(*tile.label.borrow(), Some("2".to_string()), "the old loop skipped this write: its cached 2 had not changed");
        assert_eq!(events, ["dock label changed outside the app (1 times): showed none, last written 2"]);

        assert!(check(&mut state, Ok(0), tile.dock()).is_empty());
        assert_eq!(*tile.label.borrow(), None);
        assert_eq!(*tile.writes.borrow(), [Some("2".to_string()), Some("2".to_string()), None]);
    }

    #[test]
    fn a_fight_over_the_label_is_logged_on_the_1st_2nd_4th_and_8th_time() {
        let tile = Tile::new(None);
        let mut state = BadgeState::default();
        check(&mut state, Ok(1), tile.dock());
        let mut logged = Vec::new();
        for round in 1..=9 {
            tile.clear_from_outside();
            if !check(&mut state, Ok(1), tile.dock()).is_empty() {
                logged.push(round);
            }
            assert_eq!(*tile.label.borrow(), Some("1".to_string()), "written back every time");
        }
        assert_eq!(logged, [1, 2, 4, 8]);
    }

    #[test]
    fn a_write_the_dock_does_not_take_is_a_failure_logged_once_until_it_recovers() {
        let mut tile = Tile::new(None);
        tile.takes_writes = false;
        let mut state = BadgeState::default();
        assert_eq!(check(&mut state, Ok(1), tile.dock()), ["failing: not-applied"]);
        assert!(check(&mut state, Ok(1), tile.dock()).is_empty(), "the same failure is not logged every 10 s");
        assert_eq!(tile.writes.borrow().len(), 2, "it keeps trying: the label still differs");
        tile.takes_writes = true;
        assert_eq!(check(&mut state, Ok(1), tile.dock()), ["recovered (was not-applied)"]);
        assert!(check(&mut state, Ok(1), tile.dock()).is_empty());
    }

    #[test]
    fn a_main_thread_that_does_not_answer_forgets_the_last_write() {
        let tile = Tile::new(None);
        let mut state = BadgeState::default();
        check(&mut state, Ok(1), tile.dock());
        let events = check(&mut state, Ok(2), |_, _| Err(BadgeFailure::MainThreadTimeout));
        assert_eq!(events, ["failing: main-thread-timeout"]);
        // The late write landed after all: the Dock shows 2, which is not «changed outside the app».
        *tile.label.borrow_mut() = Some("2".into());
        assert_eq!(check(&mut state, Ok(2), tile.dock()), ["recovered (was main-thread-timeout)"]);
        assert_eq!(tile.writes.borrow().len(), 1);
    }

    #[test]
    fn an_unanswered_sidecar_keeps_the_badge_then_clears_it_and_logs_one_line() {
        let tile = Tile::new(None);
        let mut state = BadgeState::default();
        check(&mut state, Ok(3), tile.dock());
        assert_eq!(check(&mut state, Err(BadgeFailure::Connect), tile.dock()), ["failing: connect"]);
        assert!(check(&mut state, Err(BadgeFailure::Connect), tile.dock()).is_empty());
        assert_eq!(*tile.label.borrow(), Some("3".to_string()), "kept while it may be a short blip");
        assert!(check(&mut state, Err(BadgeFailure::Connect), tile.dock()).is_empty());
        assert_eq!(*tile.label.borrow(), None, "cleared after three unanswered checks: unknown is not a stale count");
        assert_eq!(check(&mut state, Err(BadgeFailure::Proof), tile.dock()), ["failing: proof (was connect)"]);
        assert_eq!(check(&mut state, Ok(0), tile.dock()), ["recovered (was proof)"]);
    }

    #[test]
    fn log_lines_carry_no_error_text_ids_or_odd_labels() {
        let secret = "AgentsToZ 로컬 API JSON 오류: capability=abc123 session-00000007";
        let tile = Tile::new(Some("hello\nworld"));
        let mut state = BadgeState::default();
        state.last_written = Some(Some("2".into()));
        state.failures = CLEAR_AFTER_FAILURES - 1;
        let events = check(&mut state, Err(classify_request_error(secret)), tile.dock());
        assert_eq!(events, ["dock label changed outside the app (1 times): showed other, last written 2", "failing: malformed"]);
        let line = log_line("2026-12-07T09:00:00.000Z", &events[1]);
        assert_eq!(line, "[attention-badge] 2026-12-07T09:00:00.000Z failing: malformed\n");
        for event in &events {
            assert!(!event.contains("abc123") && !event.contains("session-") && !event.contains('\n'));
        }
    }

    #[test]
    fn the_main_thread_wait_is_short_against_the_period() {
        assert_eq!(MAIN_THREAD_WAIT, Duration::from_secs(2));
        assert!(MAIN_THREAD_WAIT * 4 < PERIOD);
    }
}
