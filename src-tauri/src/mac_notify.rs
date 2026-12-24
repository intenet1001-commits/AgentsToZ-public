//! 「AI가 답을 기다릴 때」 as this app's own macOS notification (desk review 3921 ⑦, 2026-12-07).
//!
//! A session sat in 「응답 필요」 for six minutes and the Mac said nothing: the page that announced questions pauses its
//! activity loop while the main window is hidden or covered. The sidecar now decides which questions to tell
//! (src/deviceNotifyMacHost.ts: this Mac's choice, quiet hours, once per (session, turn), at most one per session every
//! 10 s), and this thread takes them with a long-poll over the existing authenticated local route
//! (`{operation:'device-notices'}` on `/api/agent-runtime/weekly-usage`) and posts each one through
//! `UNUserNotificationCenter`, so the notification is this app's and a click comes back here. No new route, no DTO key.
//!
//! A click on a notification brings the main window forward (as a Dock click does, so a hidden page is awake) and sends
//! `ATTENTION_OPEN_EVENT` with the session id; the page opens that session's Workroom through the same tail as
//! 「응답 필요 1」 (src/macNoticeOpen.ts).
//!
//! Permission: macOS asks the person once, the first time a question is to be shown (never at launch). The app does not
//! work around a refusal — a question it may not show is dropped, and the log says so once.
//!
//! Only an app bundle has a notification center (`UNUserNotificationCenter` raises without one), so `tauri dev`'s bare
//! binary starts nothing. The framework is loaded at run time, so a macOS without it starts nothing either.
//!
//! Log lines go to the sidecar's log file (`logs/api-sidecar.log`) like the Dock badge's: fixed words only, never the
//! capability, an answer body, a session id or the notification text.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use crate::attention_badge::BadgeFailure;
#[cfg(target_os = "macos")]
use crate::attention_badge::classify_request_error;
use std::time::Duration;

/// Rust → main window, with the session id as payload (src/macNoticeOpen.ts `MAC_NOTICE_OPEN_EVENT`).
pub(crate) const ATTENTION_OPEN_EVENT: &str = "agentstoz-main:attention-open";
/// The longest the sidecar holds one take (src/deviceNotifyMacHost.ts `DEVICE_NOTIFY_MAC_WAIT_MS`).
pub(crate) const NOTICES_WAIT_MS: u64 = 25_000;
/// How long this thread waits for a take's answer (lib.rs `agent_runtime_response_timeout`): the hold plus a margin.
pub(crate) const RESPONSE_TIMEOUT: Duration = Duration::from_secs(30);
/// After a take that failed, the next one waits this long, so a sidecar that is down is not asked in a tight loop.
pub(crate) const RETRY_AFTER: Duration = Duration::from_secs(5);
pub(crate) const WEEKLY_USAGE_PATH: &str = "/api/agent-runtime/weekly-usage";
pub(crate) const NOTICES_OPERATION: &str = "device-notices";
/// One notification per (session, turn): a second post of the same question replaces the first instead of stacking.
const IDENTIFIER_PREFIX: &str = "agentstoz.needs-answer.";
/// `UNNotificationPresentationOptionBanner | List`: macOS asks only while this app is in front, and then the question is still
/// shown (a covered window, another window of the app) but without the sound — the person may be typing in that very session
/// (desk-fix review 2, 2026-12-07). Behind other apps the notification keeps its default sound.
pub(crate) const PRESENT_OPTIONS: usize = (1 << 4) | (1 << 3);
/// `UNAuthorizationOptionAlert | Sound`.
pub(crate) const AUTHORIZATION_OPTIONS: usize = (1 << 2) | (1 << 1);
/// What a click on the notification itself (not a button) reports.
const DEFAULT_ACTION: &str = "com.apple.UNNotificationDefaultActionIdentifier";
const LOG_PREFIX: &str = "[mac-notify]";
const TITLE_MAX: usize = 120;
const BODY_MAX: usize = 400;

/// One question the sidecar decided to tell.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Notice {
    pub(crate) seq: u64,
    pub(crate) session_id: String,
    pub(crate) turn: u64,
    pub(crate) title: String,
    pub(crate) body: String,
}

/// One take's answer: the sidecar run it came from, its newest number, and the questions after this thread's cursor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct NoticePage {
    pub(crate) boot: String,
    pub(crate) cursor: u64,
    pub(crate) notices: Vec<Notice>,
}

/// A Workroom session id as the activity protocol has it (src/workroomActivityProtocol.ts).
pub(crate) fn valid_session_id(value: &str) -> bool {
    (8..=160).contains(&value.len()) && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

/// A sidecar run's name as `DeviceNotifyMacHost.boot` writes it (a UUID; src/weeklyUsage.ts accepts `[0-9a-f-]{1,64}`).
fn valid_boot(value: &str) -> bool {
    (1..=64).contains(&value.len()) && value.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte) || byte == b'-')
}

/// The take request. The cursor is sent only with the run it belongs to: a sidecar that restarted reads from its start.
pub(crate) fn notices_request(boot: Option<&str>, after: u64) -> serde_json::Value {
    match boot {
        Some(boot) => serde_json::json!({"operation": NOTICES_OPERATION, "boot": boot, "after": after, "waitMs": NOTICES_WAIT_MS}),
        None => serde_json::json!({"operation": NOTICES_OPERATION, "waitMs": NOTICES_WAIT_MS}),
    }
}

/// One `{status, body}` answer of the authenticated local route → the page. Anything not exactly as the sidecar writes
/// it is malformed as a whole; nothing from it is shown.
pub(crate) fn parse_notices(answer: &serde_json::Value) -> Result<NoticePage, BadgeFailure> {
    let status = answer.get("status").and_then(serde_json::Value::as_u64).ok_or(BadgeFailure::Malformed)?;
    if !(200..300).contains(&status) {
        return Err(BadgeFailure::Status(u16::try_from(status).unwrap_or(u16::MAX)));
    }
    let body = answer.get("body").ok_or(BadgeFailure::Malformed)?;
    let boot = body.get("boot").and_then(serde_json::Value::as_str).filter(|boot| valid_boot(boot)).ok_or(BadgeFailure::Malformed)?;
    let cursor = body.get("cursor").and_then(serde_json::Value::as_u64).ok_or(BadgeFailure::Malformed)?;
    let notices = body
        .get("notices")
        .and_then(serde_json::Value::as_array)
        .ok_or(BadgeFailure::Malformed)?
        .iter()
        .map(parse_notice)
        .collect::<Option<Vec<_>>>()
        .ok_or(BadgeFailure::Malformed)?;
    Ok(NoticePage { boot: boot.to_string(), cursor, notices })
}

fn parse_notice(value: &serde_json::Value) -> Option<Notice> {
    let text = |key: &str, max: usize| {
        value.get(key).and_then(serde_json::Value::as_str).filter(|text| !text.is_empty() && text.chars().count() <= max).map(str::to_string)
    };
    Some(Notice {
        seq: value.get("seq").and_then(serde_json::Value::as_u64).filter(|seq| *seq > 0)?,
        session_id: value.get("sessionId").and_then(serde_json::Value::as_str).filter(|id| valid_session_id(id))?.to_string(),
        turn: value.get("turn").and_then(serde_json::Value::as_u64)?,
        title: text("title", TITLE_MAX)?,
        body: text("body", BODY_MAX)?,
    })
}

pub(crate) fn notification_identifier(session_id: &str, turn: u64) -> String {
    format!("{IDENTIFIER_PREFIX}{session_id}.{turn}")
}

/// The session a clicked notification names; None for anything this app did not post.
pub(crate) fn session_from_identifier(identifier: &str) -> Option<&str> {
    let (session, turn) = identifier.strip_prefix(IDENTIFIER_PREFIX)?.rsplit_once('.')?;
    (!turn.is_empty() && turn.bytes().all(|byte| byte.is_ascii_digit()) && valid_session_id(session)).then_some(session)
}

/// What the take loop remembers between takes.
#[derive(Debug, Default)]
pub(crate) struct TakeState {
    boot: Option<String>,
    after: u64,
    failing: Option<BadgeFailure>,
}

/// One take's result → the questions to show now and the log events. Only changes are logged: the first failure of a
/// kind, a different kind, and the recovery.
pub(crate) fn step(state: &mut TakeState, page: Result<NoticePage, BadgeFailure>) -> (Vec<Notice>, Vec<String>) {
    let mut events = Vec::new();
    let outcome = page.as_ref().map(|_| ()).map_err(|failure| *failure);
    match (state.failing, outcome) {
        (None, Err(failure)) => events.push(format!("failing: {}", failure.code())),
        (Some(was), Err(failure)) if was != failure => events.push(format!("failing: {} (was {})", failure.code(), was.code())),
        (Some(was), Ok(())) => events.push(format!("recovered (was {})", was.code())),
        _ => {}
    }
    state.failing = outcome.err();
    let Ok(page) = page else { return (Vec::new(), events) };
    // Same run: only what is after this thread's cursor. Another run (or the first answer): all it still keeps is new.
    let same = state.boot.as_deref() == Some(page.boot.as_str());
    let after = if same { state.after } else { 0 };
    let show = page.notices.into_iter().filter(|notice| notice.seq > after).collect();
    state.after = if same { state.after.max(page.cursor) } else { page.cursor };
    state.boot = Some(page.boot);
    (show, events)
}

fn record(events: &[String]) {
    crate::attention_badge::append_sidecar_log(LOG_PREFIX, events);
}

#[cfg(target_os = "macos")]
static APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

/// The last permission answer the log reported: 0 none yet, 1 allowed, 2 not allowed.
#[cfg(target_os = "macos")]
static PERMISSION: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);

/// Installs the click handler and starts the take thread. Called from `setup`, which runs on the main thread.
#[cfg(target_os = "macos")]
pub(crate) fn spawn(app: tauri::AppHandle) {
    use tauri::Manager;
    if !center::bundled() {
        record(&["not started: no app bundle".to_string()]);
        return;
    }
    let _ = APP.set(app.clone());
    if !center::install() {
        record(&["not started: no notification center".to_string()]);
        return;
    }
    let started = std::thread::Builder::new().name("mac-notify".into()).spawn(move || {
        record(&["started".to_string()]);
        let mut state = TakeState::default();
        loop {
            let capability = app
                .state::<crate::AppState>()
                .agent_runtime_capability
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .clone();
            let page = match capability {
                None => Err(BadgeFailure::NoCapability),
                Some(capability) => crate::authenticated_agent_runtime_request(
                    &capability,
                    WEEKLY_USAGE_PATH,
                    "POST",
                    Some(notices_request(state.boot.as_deref(), state.after)),
                )
                .map_err(|error| classify_request_error(&error))
                .and_then(|answer| parse_notices(&answer)),
            };
            let failed = page.is_err();
            let (show, events) = step(&mut state, page);
            record(&events);
            for notice in &show {
                center::post(notice);
            }
            if failed {
                std::thread::sleep(RETRY_AFTER);
            }
        }
    });
    if started.is_err() {
        record(&["could not start".to_string()]);
    }
}

/// A click: the main window comes forward first (a hidden page wakes for the event), then it is told which session.
#[cfg(target_os = "macos")]
fn open_session(session_id: String) {
    use tauri::{Emitter, Manager};
    let Some(app) = APP.get() else { return };
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.show();
        let _ = main.unminimize();
        let _ = main.set_focus();
    }
    let _ = app.emit_to("main", ATTENTION_OPEN_EVENT, session_id);
}

#[cfg(target_os = "macos")]
fn note_permission(allowed: bool) {
    use std::sync::atomic::Ordering;
    let now = if allowed { 1 } else { 2 };
    if PERMISSION.swap(now, Ordering::Relaxed) != now {
        record(&[if allowed { "notifications allowed" } else { "notifications not allowed: questions are not shown" }.to_string()]);
    }
}

/// `UNUserNotificationCenter` through the Objective-C runtime. Every call is inside `objc2::exception::catch`: an
/// Objective-C exception must not unwind into Rust.
#[cfg(target_os = "macos")]
mod center {
    use super::{note_permission, notification_identifier, open_session, record, session_from_identifier, Notice};
    use super::{AUTHORIZATION_OPTIONS, BODY_MAX, DEFAULT_ACTION, PRESENT_OPTIONS, TITLE_MAX};
    use block2::{Block, RcBlock};
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, AnyProtocol, Bool, ClassBuilder, NSObject, Sel};
    use objc2::{msg_send, sel, ClassType};
    use objc2_foundation::{NSBundle, NSString};
    use std::panic::AssertUnwindSafe;

    const FRAMEWORK: &str = "/System/Library/Frameworks/UserNotifications.framework";

    /// This process runs from an app bundle with an identifier.
    pub(super) fn bundled() -> bool {
        let bundle = NSBundle::mainBundle();
        bundle.bundleIdentifier().is_some() && bundle.bundlePath().to_string().ends_with(".app")
    }

    fn catch<R>(work: impl FnOnce() -> Option<R>) -> Option<R> {
        objc2::exception::catch(AssertUnwindSafe(work)).ok().flatten()
    }

    /// The framework, loaded at run time (no link-time dependency), then the center.
    fn current() -> Option<Retained<AnyObject>> {
        let class = match AnyClass::get(c"UNUserNotificationCenter") {
            Some(class) => class,
            None => {
                let bundle = NSBundle::bundleWithPath(&NSString::from_str(FRAMEWORK))?;
                if !unsafe { bundle.load() } {
                    return None;
                }
                AnyClass::get(c"UNUserNotificationCenter")?
            }
        };
        unsafe { msg_send![class, currentNotificationCenter] }
    }

    /// Sets this app's delegate (clicks, and banners while the app is in front). The center holds it weakly, so it is kept
    /// for the life of the app.
    pub(super) fn install() -> bool {
        catch(|| {
            let center = current()?;
            let class = delegate_class()?;
            let delegate: Option<Retained<AnyObject>> = unsafe { msg_send![class, new] };
            let delegate = delegate?;
            let _: () = unsafe { msg_send![&*center, setDelegate: &*delegate] };
            std::mem::forget(delegate);
            Some(())
        })
        .is_some()
    }

    fn delegate_class() -> Option<&'static AnyClass> {
        static CLASS: std::sync::OnceLock<Option<&'static AnyClass>> = std::sync::OnceLock::new();
        *CLASS.get_or_init(|| {
            let mut builder = ClassBuilder::new(c"AgentsToZMacNoticeDelegate", NSObject::class())?;
            if let Some(protocol) = AnyProtocol::get(c"UNUserNotificationCenterDelegate") {
                builder.add_protocol(protocol);
            }
            unsafe {
                builder.add_method(
                    sel!(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:),
                    did_receive as unsafe extern "C-unwind" fn(_, _, _, _, _),
                );
                builder.add_method(
                    sel!(userNotificationCenter:willPresentNotification:withCompletionHandler:),
                    will_present as unsafe extern "C-unwind" fn(_, _, _, _, _),
                );
            }
            Some(builder.register())
        })
    }

    unsafe extern "C-unwind" fn did_receive(_this: &AnyObject, _cmd: Sel, _center: &AnyObject, response: &AnyObject, done: &Block<dyn Fn()>) {
        let session = catch(|| clicked_session(response));
        if let Some(session) = session {
            record(&["opened from a notification".to_string()]);
            open_session(session);
        }
        done.call(());
    }

    unsafe extern "C-unwind" fn will_present(_this: &AnyObject, _cmd: Sel, _center: &AnyObject, _notification: &AnyObject, done: &Block<dyn Fn(usize)>) {
        done.call((PRESENT_OPTIONS,));
    }

    fn clicked_session(response: &AnyObject) -> Option<String> {
        let action: Option<Retained<NSString>> = unsafe { msg_send![response, actionIdentifier] };
        if action?.to_string() != DEFAULT_ACTION {
            return None;
        }
        let notification: Option<Retained<AnyObject>> = unsafe { msg_send![response, notification] };
        let notification = notification?;
        let request: Option<Retained<AnyObject>> = unsafe { msg_send![&*notification, request] };
        let request = request?;
        let identifier: Option<Retained<NSString>> = unsafe { msg_send![&*request, identifier] };
        session_from_identifier(&identifier?.to_string()).map(str::to_string)
    }

    /// Asks for permission (macOS shows its prompt only the first time) and, once allowed, adds the notification.
    pub(super) fn post(notice: &Notice) {
        let identifier = notification_identifier(&notice.session_id, notice.turn);
        let title: String = notice.title.chars().take(TITLE_MAX).collect();
        let body: String = notice.body.chars().take(BODY_MAX).collect();
        let asked = catch(|| {
            let center = current()?;
            let then: RcBlock<dyn Fn(Bool, *mut AnyObject)> = RcBlock::new(move |allowed: Bool, _error: *mut AnyObject| {
                note_permission(allowed.as_bool());
                if allowed.as_bool() && catch(|| add(&identifier, &title, &body)).is_none() {
                    record(&["could not post a notification".to_string()]);
                }
            });
            let _: () = unsafe { msg_send![&*center, requestAuthorizationWithOptions: AUTHORIZATION_OPTIONS, completionHandler: &*then] };
            Some(())
        });
        if asked.is_none() {
            record(&["could not ask for notification permission".to_string()]);
        }
    }

    fn add(identifier: &str, title: &str, body: &str) -> Option<()> {
        let center = current()?;
        let content: Option<Retained<AnyObject>> = unsafe { msg_send![AnyClass::get(c"UNMutableNotificationContent")?, new] };
        let content = content?;
        let _: () = unsafe { msg_send![&*content, setTitle: &*NSString::from_str(title)] };
        let _: () = unsafe { msg_send![&*content, setBody: &*NSString::from_str(body)] };
        let sound: Option<Retained<AnyObject>> = unsafe { msg_send![AnyClass::get(c"UNNotificationSound")?, defaultSound] };
        if let Some(sound) = &sound {
            let _: () = unsafe { msg_send![&*content, setSound: &**sound] };
        }
        let request: Option<Retained<AnyObject>> = unsafe {
            msg_send![
                AnyClass::get(c"UNNotificationRequest")?,
                requestWithIdentifier: &*NSString::from_str(identifier),
                content: &*content,
                trigger: None::<&AnyObject>
            ]
        };
        let request = request?;
        let added: RcBlock<dyn Fn(*mut AnyObject)> = RcBlock::new(|error: *mut AnyObject| {
            if !error.is_null() {
                record(&["could not post a notification".to_string()]);
            }
        });
        let _: () = unsafe { msg_send![&*center, addNotificationRequest: &*request, withCompletionHandler: &*added] };
        Some(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn notice(seq: u64, session: &str, turn: u64) -> serde_json::Value {
        json!({"seq": seq, "sessionId": session, "turn": turn, "title": "답이 필요합니다", "body": "블로그 · AI가 답을 기다립니다."})
    }
    fn answer(status: u64, boot: &str, cursor: u64, notices: Vec<serde_json::Value>) -> serde_json::Value {
        // The route adds `interruptions` to every object answer (api-server.ts, weekly-usage).
        json!({"status": status, "body": {"boot": boot, "cursor": cursor, "notices": notices, "interruptions": []}})
    }
    const BOOT: &str = "b0000000-0000-4000-8000-000000000001";

    #[test]
    fn the_names_and_the_hold_are_the_ones_the_page_and_the_sidecar_use() {
        let page = include_str!("../../src/macNoticeOpen.ts");
        assert!(page.contains(&format!("export const MAC_NOTICE_OPEN_EVENT = '{ATTENTION_OPEN_EVENT}';")));
        let host = include_str!("../../src/deviceNotifyMacHost.ts");
        assert!(host.contains("export const DEVICE_NOTIFY_MAC_WAIT_MS = 25_000;"));
        assert_eq!(NOTICES_WAIT_MS, 25_000);
        let usage = include_str!("../../src/weeklyUsage.ts");
        assert!(usage.contains(&format!("export const WEEKLY_USAGE_PATH='{WEEKLY_USAGE_PATH}';")));
        assert!(usage.contains(&format!("'{NOTICES_OPERATION}'")));
        // The app waits longer than the sidecar holds, and the route is one the app may call.
        assert!(RESPONSE_TIMEOUT >= Duration::from_millis(NOTICES_WAIT_MS) + Duration::from_secs(5));
        assert_eq!(crate::agent_runtime_response_timeout("POST", WEEKLY_USAGE_PATH, Some(&notices_request(None, 0))), RESPONSE_TIMEOUT);
        assert_eq!(crate::agent_runtime_response_timeout("POST", WEEKLY_USAGE_PATH, Some(&notices_request(Some(BOOT), 3))), RESPONSE_TIMEOUT);
        // Every other usage operation keeps the default.
        assert_eq!(crate::agent_runtime_response_timeout("POST", WEEKLY_USAGE_PATH, Some(&json!({"operation": "status"}))), Duration::from_secs(20));
        assert_eq!(crate::agent_runtime_response_timeout("POST", WEEKLY_USAGE_PATH, Some(&json!({"operation": "device-notify"}))), Duration::from_secs(20));
        assert!(crate::is_allowed_agent_runtime_route("POST", WEEKLY_USAGE_PATH));
        // `Banner | List` while this app is in front — no sound over the window the person may be typing in (desk-fix review 2,
        // 2026-12-07) — and `Alert | Sound` asked for (the sound is for a question that arrives while the app is behind).
        assert_eq!(PRESENT_OPTIONS, 24);
        assert_eq!(AUTHORIZATION_OPTIONS, 6);
    }

    #[test]
    fn the_take_request_carries_only_what_the_sidecar_accepts() {
        // src/weeklyUsage.ts takes operation, boot, after and waitMs, nothing else.
        assert_eq!(notices_request(None, 0), json!({"operation": "device-notices", "waitMs": 25_000}));
        assert_eq!(notices_request(None, 7), json!({"operation": "device-notices", "waitMs": 25_000}));
        assert_eq!(notices_request(Some(BOOT), 7), json!({"operation": "device-notices", "boot": BOOT, "after": 7, "waitMs": 25_000}));
    }

    #[test]
    fn a_page_is_read_exactly_or_not_at_all() {
        let page = parse_notices(&answer(200, BOOT, 2, vec![notice(1, "session-a1", 2), notice(2, "session-b1", 1)])).unwrap();
        assert_eq!(page.boot, BOOT);
        assert_eq!(page.cursor, 2);
        assert_eq!(page.notices, vec![
            Notice { seq: 1, session_id: "session-a1".into(), turn: 2, title: "답이 필요합니다".into(), body: "블로그 · AI가 답을 기다립니다.".into() },
            Notice { seq: 2, session_id: "session-b1".into(), turn: 1, title: "답이 필요합니다".into(), body: "블로그 · AI가 답을 기다립니다.".into() },
        ]);
        assert_eq!(parse_notices(&answer(200, BOOT, 0, vec![])).unwrap().notices, vec![]);
        // A refused take is unknown, not empty.
        assert_eq!(parse_notices(&answer(400, BOOT, 0, vec![])), Err(BadgeFailure::Status(400)));
        assert_eq!(parse_notices(&json!({"body": {"boot": BOOT, "cursor": 0, "notices": []}})), Err(BadgeFailure::Malformed));
        let bad_notices = [
            json!({"seq": 1, "sessionId": "short", "turn": 1, "title": "t", "body": "b"}),
            json!({"seq": 1, "sessionId": "session/../a1", "turn": 1, "title": "t", "body": "b"}),
            json!({"seq": 0, "sessionId": "session-a1", "turn": 1, "title": "t", "body": "b"}),
            json!({"seq": 1, "sessionId": "session-a1", "turn": -1, "title": "t", "body": "b"}),
            json!({"seq": 1, "sessionId": "session-a1", "turn": 1, "title": "", "body": "b"}),
            json!({"seq": 1, "sessionId": "session-a1", "turn": 1, "title": "t"}),
            json!({"seq": 1, "sessionId": "session-a1", "turn": 1, "title": "t", "body": "x".repeat(BODY_MAX + 1)}),
            json!("session-a1"),
        ];
        for bad in bad_notices {
            assert_eq!(parse_notices(&answer(200, BOOT, 1, vec![bad.clone()])), Err(BadgeFailure::Malformed), "{bad}");
        }
        for boot in ["", "B0000000", "x".repeat(65).as_str(), "../boot"] {
            assert_eq!(parse_notices(&answer(200, boot, 0, vec![])), Err(BadgeFailure::Malformed), "{boot}");
        }
        assert_eq!(parse_notices(&json!({"status": 200, "body": {"boot": BOOT, "cursor": -1, "notices": []}})), Err(BadgeFailure::Malformed));
        assert_eq!(parse_notices(&json!({"status": 200, "body": {"boot": BOOT, "cursor": 0, "notices": "x"}})), Err(BadgeFailure::Malformed));
    }

    #[test]
    fn a_notification_names_its_session_and_turn_and_a_click_reads_only_ours() {
        assert_eq!(notification_identifier("session-a1", 3), "agentstoz.needs-answer.session-a1.3");
        assert_eq!(session_from_identifier("agentstoz.needs-answer.session-a1.3"), Some("session-a1"));
        let uuid = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";
        assert_eq!(session_from_identifier(&notification_identifier(uuid, 12)), Some(uuid));
        for other in ["", "agentstoz.needs-answer.", "agentstoz.needs-answer.session-a1", "agentstoz.needs-answer.session-a1.x",
            "agentstoz.needs-answer.short.1", "other.session-a1.1", "agentstoz.needs-answer.session a1.1", "agentstoz.needs-answer.session-a1.1.2"] {
            assert_eq!(session_from_identifier(other), None, "{other}");
        }
        assert!(valid_session_id("session-ask-1"));
        assert!(!valid_session_id(&"x".repeat(161)));
    }

    #[test]
    fn each_question_is_shown_once_and_a_restarted_sidecar_is_read_from_its_start() {
        let page = |boot: &str, cursor: u64, notices: &[(u64, &str)]| NoticePage {
            boot: boot.into(),
            cursor,
            notices: notices.iter().map(|(seq, session)| Notice { seq: *seq, session_id: (*session).into(), turn: 1, title: "t".into(), body: "b".into() }).collect(),
        };
        let mut state = TakeState::default();
        // First contact: what the sidecar still keeps is fresh (it drops anything older than a minute).
        let (show, events) = step(&mut state, Ok(page(BOOT, 2, &[(1, "session-a1"), (2, "session-b1")])));
        assert_eq!(show.iter().map(|n| n.seq).collect::<Vec<_>>(), vec![1, 2]);
        assert!(events.is_empty());
        assert_eq!(notices_request(state.boot.as_deref(), state.after), notices_request(Some(BOOT), 2));
        // An answer that repeats what was shown (the sidecar answered from an older cursor) shows nothing twice.
        let (show, _) = step(&mut state, Ok(page(BOOT, 3, &[(2, "session-b1"), (3, "session-c1")])));
        assert_eq!(show.iter().map(|n| n.seq).collect::<Vec<_>>(), vec![3]);
        // A wait that ended empty.
        let (show, _) = step(&mut state, Ok(page(BOOT, 3, &[])));
        assert!(show.is_empty());
        // The sidecar restarted: its numbers start again, and its questions are new.
        let other = "c0000000-0000-4000-8000-000000000001";
        let (show, _) = step(&mut state, Ok(page(other, 1, &[(1, "session-d1")])));
        assert_eq!(show.iter().map(|n| n.session_id.as_str()).collect::<Vec<_>>(), vec!["session-d1"]);
        assert_eq!(notices_request(state.boot.as_deref(), state.after), notices_request(Some(other), 1));
    }

    #[test]
    fn failures_are_logged_when_they_change_and_show_nothing() {
        let mut state = TakeState::default();
        let (show, events) = step(&mut state, Err(BadgeFailure::Connect));
        assert!(show.is_empty());
        assert_eq!(events, vec!["failing: connect".to_string()]);
        assert!(step(&mut state, Err(BadgeFailure::Connect)).1.is_empty());
        assert_eq!(step(&mut state, Err(BadgeFailure::Status(400))).1, vec!["failing: status-400 (was connect)".to_string()]);
        // The cursor is kept across failures.
        state.boot = Some(BOOT.into());
        state.after = 4;
        let (_, events) = step(&mut state, Ok(NoticePage { boot: BOOT.into(), cursor: 4, notices: vec![] }));
        assert_eq!(events, vec!["recovered (was status-400)".to_string()]);
        assert!(step(&mut state, Ok(NoticePage { boot: BOOT.into(), cursor: 4, notices: vec![] })).1.is_empty());
        // A line carries the fixed words and nothing from the notice.
        let line = crate::attention_badge::prefixed_log_line(LOG_PREFIX, "2026-12-07T09:00:00.000Z", &events[0]);
        assert_eq!(line, "[mac-notify] 2026-12-07T09:00:00.000Z recovered (was status-400)\n");
    }
}
