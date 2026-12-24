//! Workroom pop-out windows (VOC 2026-09-25).
//!
//! The main window asks for a pop-out; Rust creates the webview so no window
//! needs a JS window-creation permission. The pop-out loads the same bundle with
//! a query that renders only the Workroom. The query grammar is shared with
//! `src/workroomPopout.ts` through `tests/fixtures/workroom-popout-golden.json`.
//! Closing a pop-out only destroys that webview; CLI sessions live in the sidecar.
//! `view=browser`, the one optional sixth key, opens the session in its browser view (src/workroomBrowserPlacement.ts);
//! such a window remembers its size and place (src-tauri/src/browser_window.rs).

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

const KEYS: [&str; 5] = ["workroom-popout", "session", "target", "agent", "bypass"];
const AGENTS: [&str; 4] = ["codex", "claude", "hermes", "agy"];
const VIEW: &str = "view";
const BROWSER_VIEW: &str = "browser";
/// The page event that switches an open Workroom window to a session's browser view (src/workroomBrowserPlacement.ts).
#[cfg_attr(not(all(target_os="macos",feature="embedded-browser")),allow(dead_code))]
const BROWSER_VIEW_EVENT: &str = "agentstoz-workroom-browser-view";

static NEXT_POPOUT: AtomicU64 = AtomicU64::new(1);

fn is_opaque_id(value: &str) -> bool {
    (8..=160).contains(&value.len())
        && value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Exactly the five keys, each once, opaque ids only, plus at most `view=browser`. Anything else is refused.
pub(crate) fn validate_workroom_popout_query(query: &str) -> Result<(), String> {
    let reject = || Err("분리할 워크룸 세션 정보가 올바르지 않습니다.".to_string());
    if query.is_empty() || query.contains(['#', '%', '+']) {
        return reject();
    }
    let mut seen: Vec<&str> = Vec::with_capacity(KEYS.len() + 1);
    let mut values: [&str; 5] = [""; 5];
    let mut view = false;
    for pair in query.split('&') {
        let Some((key, value)) = pair.split_once('=') else { return reject() };
        if seen.contains(&key) {
            return reject();
        }
        seen.push(key);
        if key == VIEW {
            if value != BROWSER_VIEW { return reject(); }
            view = true;
            continue;
        }
        let Some(index) = KEYS.iter().position(|k| *k == key) else { return reject() };
        values[index] = value;
    }
    if seen.len() != KEYS.len() + usize::from(view)
        || values[0] != "1"
        || !is_opaque_id(values[1])
        || !is_opaque_id(values[2])
        || !AGENTS.contains(&values[3])
        || !(values[4] == "0" || values[4] == "1")
    {
        return reject();
    }
    Ok(())
}

fn query_value<'a>(query: &'a str, key: &str) -> Option<&'a str> {
    query.split('&').find_map(|pair| pair.split_once('=').filter(|(k, _)| *k == key).map(|(_, v)| v))
}
/// A valid query that asks for the browser view.
pub(crate) fn wants_browser_view(query: &str) -> bool {
    query_value(query, VIEW) == Some(BROWSER_VIEW)
}
/// Whether an open pop-out (the query it was opened with) is the one to show again for `requested`: the same five keys,
/// or — for the browser view — the same session with the same `bypass`, whatever agent it was opened with. A window opened
/// with bypass on is never reused for a request with it off: its later starts would still bypass.
#[cfg_attr(not(all(target_os="macos",feature="embedded-browser")),allow(dead_code))]
pub(crate) fn popout_matches(existing: &str, requested: &str) -> bool {
    let core = |query: &str| query.split('&').filter(|pair| !pair.starts_with("view=")).collect::<Vec<_>>().join("&");
    core(existing) == core(requested)
        || wants_browser_view(requested) && ["session", "bypass"].iter().all(|key| query_value(existing, key).is_some_and(|value| query_value(requested, key) == Some(value)))
}
/// The script that asks an open Workroom window to show `session`'s browser view (WorkroomBrowserFrame listens for it).
/// The session id is an opaque [A-Za-z0-9_-] id (validated by every caller), so it is safe inside the quotes.
#[cfg_attr(not(all(target_os="macos",feature="embedded-browser")),allow(dead_code))]
pub(crate) fn browser_view_script(session: &str) -> String {
    format!("window.dispatchEvent(new CustomEvent('{BROWSER_VIEW_EVENT}',{{detail:{{sessionId:'{session}'}}}}))")
}

/// Pop-out labels are `workroom-<n>` — the glob the pop-out capability is scoped to.
pub(crate) fn is_workroom_popout_label(label: &str) -> bool {
    let Some(number) = label.strip_prefix("workroom-") else { return false };
    (1..=6).contains(&number.len())
        && !number.starts_with('0')
        && number.bytes().all(|b| b.is_ascii_digit())
}

pub(crate) fn sanitize_workroom_popout_title(title: &str) -> String {
    let cleaned: String = title
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let short: String = cleaned.chars().take(120).collect();
    if short.is_empty() { "워크룸".to_string() } else { short }
}

/// Dock click (macOS Reopen): bring back the main window whenever it is hidden.
/// `has_visible_windows` alone is not enough once pop-outs exist — a visible
/// pop-out would otherwise leave a closed (hidden) main window unreachable.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn should_restore_main_on_reopen(has_visible_windows: bool, main_visible: bool) -> bool {
    !has_visible_windows || !main_visible
}

/// Rust → main window: a Dock click the page may answer by opening the one session waiting on a question, through the
/// same tail as 「응답 필요 1」 and ⌘J (src/dockReopenAttention.ts). The page decides: only it knows the unsaved permission
/// mode a Workroom window opens with and the project title. No payload.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const DOCK_REOPEN_EVENT: &str = "agentstoz-main:dock-reopen";

/// A window that has had the keys at least this long when the Dock is clicked had them before the click: the person was
/// already working in the app (maybe typing there), not coming back from another app. The keys the click's own activation
/// hands back arrive within a few milliseconds of the Reopen event. Too short a value only means no jump (today's behavior).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const DOCK_REOPEN_FRESH_FOCUS: Duration = Duration::from_millis(1_000);

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct DockReopenPlan {
    /// Bring back the main window (unchanged rule, `should_restore_main_on_reopen`).
    pub(crate) restore_main: bool,
    /// Ask the main page for the one waiting session (`DOCK_REOPEN_EVENT`).
    pub(crate) ask_main: bool,
}

/// Dock click (desk review 3921 ⑦a): restore main as before; ask the main page to jump only when no Workroom window is on
/// screen (that window already answers) and no window of the app had the keys from before the click (never take focus
/// from a window the person may be typing in).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn dock_reopen_plan(has_visible_windows: bool, main_visible: bool, workroom_shown: bool, in_use: bool) -> DockReopenPlan {
    DockReopenPlan {
        restore_main: should_restore_main_on_reopen(has_visible_windows, main_visible),
        ask_main: !workroom_shown && !in_use,
    }
}

/// A Workroom window is on screen: visible and not minimized. A hidden one (closed while it holds browser pages) and every
/// other window (voice, browser, rooms…) do not count. Items are `(label, visible, minimized)`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn workroom_window_shown<'a>(windows: impl IntoIterator<Item = (&'a str, bool, bool)>) -> bool {
    windows.into_iter().any(|(label, visible, minimized)| is_workroom_popout_label(label) && visible && !minimized)
}

/// Which of the app's windows has the keys, and since when (fed by `WindowEvent::Focused`). macOS takes the keys from the
/// key window when the app goes behind another app, so `None` also means "the person was in another app".
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Debug, Default)]
pub(crate) struct FocusTrack {
    focused: Option<(String, Instant)>,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
impl FocusTrack {
    pub(crate) fn note(&mut self, label: &str, focused: bool, now: Instant) {
        if focused {
            self.focused = Some((label.to_string(), now));
        } else if self.focused.as_ref().is_some_and(|(held, _)| held == label) {
            // A late loss from the window that had the keys before another took them does not clear the new one.
            self.focused = None;
        }
    }
    /// A window had the keys from before a click made at `now`.
    pub(crate) fn in_use(&self, now: Instant) -> bool {
        self.focused.as_ref().is_some_and(|(_, since)| now.checked_duration_since(*since).is_some_and(|held| held >= DOCK_REOPEN_FRESH_FOCUS))
    }
}

#[cfg(target_os = "macos")]
static FOCUS: std::sync::Mutex<FocusTrack> = std::sync::Mutex::new(FocusTrack { focused: None });

/// Every window's focus change and destruction (lib.rs run loop), for `on_dock_reopen`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code, unused_variables))]
pub(crate) fn note_window_focus(label: &str, focused: bool) {
    #[cfg(target_os = "macos")]
    if let Ok(mut track) = FOCUS.lock() { track.note(label, focused, Instant::now()); }
}

/// macOS Reopen (a Dock click on the running app). Restores the main window exactly as before, then, by `dock_reopen_plan`,
/// asks the main page to open the one waiting session. Shown first, then asked, so a hidden page is awake for the event.
/// A visibility that cannot be read counts as a Workroom window on screen, and a lock that cannot be taken as in use:
/// both fall back to the old behavior.
#[cfg(target_os = "macos")]
pub(crate) fn on_dock_reopen(app: &tauri::AppHandle, has_visible_windows: bool) {
    use tauri::{Emitter, Manager};
    let Some(main) = app.get_webview_window("main") else { return };
    let windows = app.webview_windows();
    let workroom_shown = workroom_window_shown(windows.iter().filter(|(label, _)| is_workroom_popout_label(label))
        .map(|(label, window)| (label.as_str(), window.is_visible().unwrap_or(true), window.is_minimized().unwrap_or(false))));
    let in_use = FOCUS.lock().map(|track| track.in_use(Instant::now())).unwrap_or(true);
    let plan = dock_reopen_plan(has_visible_windows, main.is_visible().unwrap_or(false), workroom_shown, in_use);
    if plan.restore_main {
        let _ = main.show();
        let _ = main.unminimize();
        let _ = main.set_focus();
    }
    if plan.ask_main {
        let _ = app.emit_to("main", DOCK_REOPEN_EVENT, ());
    }
}

/// Offset of a new pop-out from the window that opened it. Each open pop-out pushes the next one
/// further down-right (wrapping after 8) so a new window never lands exactly on top of an earlier
/// one — in the real app that read as "the button did nothing".
pub(crate) fn popout_cascade_offset(open_popouts: usize) -> f64 {
    32.0 + 28.0 * (open_popouts % 8) as f64
}

#[derive(Debug, PartialEq)]
struct PopoutGeometry {
    width: f64,
    height: f64,
    x: Option<f64>,
    y: Option<f64>,
}

/// Logical work-area pixels, including monitors left of/above the primary screen.
/// Leave 16px around the window and another 32px vertically for its OS frame.
fn popout_geometry(area: Option<(f64, f64, f64, f64)>, origin: Option<(f64, f64)>, open_popouts: usize) -> PopoutGeometry {
    let offset = popout_cascade_offset(open_popouts);
    let Some((left, top, available_width, available_height)) = area else {
        return PopoutGeometry { width: 1120.0, height: 780.0, x: origin.map(|p| p.0 + offset), y: origin.map(|p| p.1 + offset) };
    };
    let width = 1120.0_f64.min(available_width - 32.0).floor();
    let height = 780.0_f64.min(available_height - 64.0).floor();
    let requested = origin.map(|p| (p.0 + offset, p.1 + offset))
        .unwrap_or((left + (available_width - width) / 2.0, top + (available_height - height) / 2.0));
    PopoutGeometry {
        width, height,
        x: Some(requested.0.clamp(left + 16.0, left + available_width - width - 16.0)),
        y: Some(requested.1.clamp(top + 16.0, top + available_height - height - 48.0)),
    }
}

/// Who may open a Workroom window: the main window, another pop-out, the voice window, the 업무 스레드 window, and the
/// 「브라우저」 window (its 「AI에게 보내기」 shows the Workroom it started).
fn may_open_popout(label: &str) -> bool {
    label == "main" || label == crate::voice_popout::LABEL || label == crate::threads_window::LABEL || label == crate::browser_window::LABEL || is_workroom_popout_label(label)
}

/// Opens one more Workroom window. Callable only from the windows `may_open_popout` names.
#[tauri::command]
pub(crate) async fn open_workroom_window(
    app: tauri::AppHandle,
    window: tauri::Window,
    query: String,
    title: String,
) -> Result<String, String> {
    use tauri::Manager;
    if !may_open_popout(window.label()) {
        return Err("이 창에서는 워크룸을 분리할 수 없습니다.".to_string());
    }
    validate_workroom_popout_query(&query)?;
    let browser_view = wants_browser_view(&query);
    #[cfg(all(target_os="macos",feature="embedded-browser"))]
    for existing in app.webview_windows().into_values(){
        if is_workroom_popout_label(existing.label())&&existing.url().ok().and_then(|url|url.query().map(str::to_string)).is_some_and(|open|popout_matches(&open,&query)){
            existing.show().map_err(|e|e.to_string())?;let _=existing.unminimize();let _=existing.set_focus();
            // The window may have been re-pointed to another session since it opened (one window, `focus_workroom_window`)
            // while its URL still names this one: select the session first, then ask its frame for the browser view.
            if browser_view {
                if let Some(script)=select_session_script(&query) {let _=existing.eval(script);}
                if let Some(session)=query_value(&query,"session") {let _=existing.eval(browser_view_script(session));}
            }
            return Ok(existing.label().to_string());
        }
    }
    let label = loop {
        let n = NEXT_POPOUT.fetch_add(1, Ordering::Relaxed);
        let candidate = format!("workroom-{}", n);
        if !is_workroom_popout_label(&candidate) {
            return Err("워크룸 창을 더 열 수 없습니다. 앱을 다시 시작해 주세요.".to_string());
        }
        if app.get_webview_window(&candidate).is_none() {
            break candidate;
        }
    };
    let open_popouts = app
        .webview_windows()
        .keys()
        .filter(|existing| is_workroom_popout_label(existing))
        .count();
    let monitor = window.current_monitor().ok().flatten().or_else(|| window.primary_monitor().ok().flatten());
    let scale = monitor.as_ref().map(|monitor| monitor.scale_factor()).or_else(|| window.scale_factor().ok());
    let origin = window.outer_position().ok().zip(scale).map(|(position, scale)| {
        let position = position.to_logical::<f64>(scale);
        (position.x, position.y)
    });
    let area = monitor.as_ref().and_then(|monitor| {
        let area = monitor.work_area();
        let position = area.position.to_logical::<f64>(monitor.scale_factor());
        let size = area.size.to_logical::<f64>(monitor.scale_factor());
        (size.width > 32.0 && size.height > 64.0).then_some((position.x, position.y, size.width, size.height))
    });
    let mut geometry = popout_geometry(area, origin, open_popouts);
    // The browser view opens where the last one was left, or large and centred: the page is what the person came for.
    if browser_view {
        if let Some(rect) = crate::browser_window::placed_geometry(&app, &window, crate::browser_window::WORKROOM) {
            geometry = PopoutGeometry { width: rect.width, height: rect.height, x: Some(rect.x), y: Some(rect.y) };
        }
    }
    let url = tauri::WebviewUrl::App(format!("index.html?{}", query).into());
    let mut builder = tauri::WebviewWindowBuilder::new(&app, &label, url)
        .title(sanitize_workroom_popout_title(&title))
        .inner_size(geometry.width, geometry.height)
        .min_inner_size(520.0_f64.min(geometry.width), 480.0_f64.min(geometry.height))
        .resizable(true);
    if let (Some(x), Some(y)) = (geometry.x, geometry.y) {
        builder = builder.position(x, y);
    }
    let opened = builder
        .build()
        .map_err(|error| format!("워크룸 창을 열지 못했습니다: {}", error))?;
    // Finder drops into this window reach its page through Rust (no event permission is granted to pop-outs).
    crate::workroom_drop::watch_popout_drops(&opened);
    if browser_view { crate::browser_window::remember_geometry(&opened, crate::browser_window::WORKROOM); }
    Ok(label)
}

/// The page event that asks an open Workroom window to select a session in its rail (src/workroomPopout.ts).
const SELECT_EVENT: &str = "agentstoz-workroom-select";

/// Which open Workroom window shows `requested` (one window, 2026-12-01): the asking window when it is one, else a window
/// already on that session, else the newest. Only a window opened with the same `bypass` is reused — a later start there
/// would otherwise run with the other setting. The browser view keeps its own window rule (`open_workroom_window`).
pub(crate) fn pick_workroom_window(open: &[(String, String)], caller: &str, requested: &str) -> Option<String> {
    if wants_browser_view(requested) { return None; }
    let bypass = query_value(requested, "bypass");
    let fits: Vec<&(String, String)> = open.iter()
        .filter(|(label, query)| is_workroom_popout_label(label) && query_value(query, "bypass") == bypass && !wants_browser_view(query))
        .collect();
    let number = |label: &str| label.strip_prefix("workroom-").and_then(|n| n.parse::<u64>().ok()).unwrap_or(0);
    fits.iter().find(|(label, _)| label == caller)
        .or_else(|| fits.iter().find(|(_, query)| query_value(query, "session") == query_value(requested, "session")))
        .or_else(|| fits.iter().max_by_key(|(label, _)| number(label)))
        .map(|(label, _)| label.clone())
}

/// Where a select request also waits on the window, for a page that has not mounted its listener yet (src/workroomPopout.ts).
const SELECT_PENDING: &str = "__agentstozWorkroomSelect";

/// The script that asks an open Workroom window to select the requested session (and, for `view=browser`, to show its
/// browser view). The request is left on the window and then dispatched, so a page still mounting applies it when its
/// listener appears. Every value is an opaque [A-Za-z0-9_-] id or a known agent (validated by
/// `validate_workroom_popout_query`), so it is safe inside the quotes.
pub(crate) fn select_session_script(query: &str) -> Option<String> {
    let (session, target, agent) = (query_value(query, "session")?, query_value(query, "target")?, query_value(query, "agent")?);
    let view = if wants_browser_view(query) { ",view:'browser'" } else { "" };
    Some(format!("window.{SELECT_PENDING}={{sessionId:'{session}',targetId:'{target}',agent:'{agent}'{view}}};window.dispatchEvent(new CustomEvent('{SELECT_EVENT}',{{detail:window.{SELECT_PENDING}}}))"))
}

/// Focuses the open Workroom window and selects the requested session in it, instead of opening another window.
/// `None`: no window fits, so the caller opens one (src/workroomPopoutClient.ts).
#[tauri::command]
pub(crate) async fn focus_workroom_window(
    app: tauri::AppHandle,
    window: tauri::Window,
    query: String,
) -> Result<Option<String>, String> {
    use tauri::Manager;
    if !may_open_popout(window.label()) {
        return Err("이 창에서는 워크룸을 열 수 없습니다.".to_string());
    }
    validate_workroom_popout_query(&query)?;
    let windows = app.webview_windows();
    let open: Vec<(String, String)> = windows.iter()
        .filter(|(label, _)| is_workroom_popout_label(label))
        .filter_map(|(label, w)| w.url().ok().and_then(|url| url.query().map(str::to_string)).map(|q| (label.clone(), q)))
        .collect();
    let Some(label) = pick_workroom_window(&open, window.label(), &query) else { return Ok(None) };
    let Some(existing) = windows.get(&label) else { return Ok(None) };
    let Some(script) = select_session_script(&query) else { return Ok(None) };
    existing.show().map_err(|e| e.to_string())?;
    let _ = existing.unminimize();
    let _ = existing.set_focus();
    existing.eval(&script).map_err(|e| e.to_string())?;
    Ok(Some(label))
}

/// Steps the whole app aside while the person picks what to capture for a Workroom request (VOC 2026-10-02),
/// then brings it back. Hiding every window (like ⌘H) frees the app behind, which the main window could
/// still cover while only a pop-out hid. A custom command, so no window capability is widened for it.
#[tauri::command]
pub(crate) async fn workroom_capture_hide_app(
    app: tauri::AppHandle,
    window: tauri::Window,
    hidden: bool,
) -> Result<(), String> {
    if window.label() != "main" && !is_workroom_popout_label(window.label()) {
        return Err("이 창에서는 화면 캡처를 할 수 없습니다.".to_string());
    }
    #[cfg(target_os = "macos")]
    {
        if hidden {
            app.hide().map_err(|error| error.to_string())?;
        } else {
            app.show().map_err(|error| error.to_string())?;
            let _ = window.set_focus();
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, hidden);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn golden() -> serde_json::Value {
        serde_json::from_str(include_str!("../../tests/fixtures/workroom-popout-golden.json")).unwrap()
    }

    #[test]
    fn each_new_popout_lands_further_down_right_and_wraps() {
        assert_eq!(popout_cascade_offset(0), 32.0);
        assert!(popout_cascade_offset(1) > popout_cascade_offset(0));
        assert!(popout_cascade_offset(7) > popout_cascade_offset(6));
        assert_eq!(popout_cascade_offset(8), popout_cascade_offset(0));
    }

    #[test]
    fn popup_geometry_fits_the_work_area_at_any_monitor_position() {
        for case in golden()["geometry"].as_array().unwrap() {
            let area = case["area"].as_array().unwrap();
            let origin = case["origin"].as_array().map(|point| (point[0].as_f64().unwrap(), point[1].as_f64().unwrap()));
            let actual = popout_geometry(Some((area[0].as_f64().unwrap(), area[1].as_f64().unwrap(), area[2].as_f64().unwrap(), area[3].as_f64().unwrap())), origin, case["open"].as_u64().unwrap() as usize);
            let expected = case["expected"].as_array().unwrap();
            assert_eq!(actual, PopoutGeometry { width: expected[0].as_f64().unwrap(), height: expected[1].as_f64().unwrap(), x: Some(expected[2].as_f64().unwrap()), y: Some(expected[3].as_f64().unwrap()) });
        }
        assert_eq!(popout_geometry(None, None, 0), PopoutGeometry { width: 1120.0, height: 780.0, x: None, y: None });
    }

    #[test]
    fn workroom_popout_query_matches_shared_golden() {
        for case in golden()["queries"].as_array().unwrap() {
            let query = case["query"].as_str().unwrap();
            let valid = case["valid"].as_bool().unwrap();
            assert_eq!(validate_workroom_popout_query(query).is_ok(), valid, "{}", query);
        }
    }

    #[test]
    fn an_open_popout_is_shown_again_for_its_query_or_for_its_session_in_the_browser_view() {
        let plain = "workroom-popout=1&session=fixture-session-alpha&target=fixture-project-alpha&agent=codex&bypass=1";
        let browser = "workroom-popout=1&session=fixture-session-alpha&target=fixture-project-alpha&agent=codex&bypass=1&view=browser";
        let other_agent_browser = "workroom-popout=1&session=fixture-session-alpha&target=fixture-project-alpha&agent=claude&bypass=1&view=browser";
        let bypass_off_browser = "workroom-popout=1&session=fixture-session-alpha&target=fixture-project-alpha&agent=codex&bypass=0&view=browser";
        let other_session = "workroom-popout=1&session=fixture-session-bravo&target=fixture-project-alpha&agent=codex&bypass=1";
        assert!(wants_browser_view(browser) && !wants_browser_view(plain));
        assert!(popout_matches(plain, plain));
        assert!(popout_matches(plain, browser), "the browser view reuses the session's open window");
        assert!(popout_matches(browser, plain), "the same five keys are the same window");
        assert!(popout_matches(plain, other_agent_browser), "the browser view matches by session, not by the exact query");
        assert!(!popout_matches(plain, bypass_off_browser), "a window that bypasses is never reused for a request without it");
        assert!(!popout_matches(bypass_off_browser.replace("&view=browser", "").as_str(), browser), "nor the other way round");
        assert!(popout_matches(bypass_off_browser.replace("&view=browser", "").as_str(), bypass_off_browser));
        assert_eq!(browser_view_script("fixture-session-alpha"), "window.dispatchEvent(new CustomEvent('agentstoz-workroom-browser-view',{detail:{sessionId:'fixture-session-alpha'}}))");
        assert!(include_str!("../../src/workroomBrowserPlacement.ts").contains(&format!("export const WORKROOM_BROWSER_VIEW_EVENT = '{BROWSER_VIEW_EVENT}';")));
        assert!(!popout_matches(other_session, browser));
        assert!(!popout_matches(plain, other_session));
        assert!(!popout_matches(other_session.replace("fixture-session-bravo", "fixture-session-alpha").replace("agent=codex", "agent=claude").as_str(), plain),
            "without the browser view another agent is another window, as before");
    }

    #[test]
    fn workroom_windows_open_only_from_the_known_windows() {
        for label in ["main", "voice-dock", "agentstoz-threads", "agentstoz-browser", "workroom-1"] { assert!(may_open_popout(label), "{}", label); }
        for label in ["agentstoz-bots", "agentstoz-rooms", "workroom-0", "", "Main"] { assert!(!may_open_popout(label), "{}", label); }
    }

    #[test]
    fn workroom_popout_labels_match_shared_golden() {
        for case in golden()["labels"].as_array().unwrap() {
            let label = case["label"].as_str().unwrap();
            assert_eq!(is_workroom_popout_label(label), case["valid"].as_bool().unwrap(), "{}", label);
        }
    }

    #[test]
    fn workroom_popout_capability_is_scoped_to_popout_labels() {
        let popout: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/workroom-popout.json")).unwrap();
        assert_eq!(popout["windows"], serde_json::json!(["workroom-*"]));
        assert_eq!(popout["permissions"], serde_json::json!(["core:window:allow-set-title", "dialog:allow-confirm"]));
        let main: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        assert_eq!(main["windows"], serde_json::json!(["main"]));
        assert!(!main.to_string().contains("create-webview"));
    }

    #[test]
    fn one_workroom_window_is_reused_for_another_session() {
        let alpha = "workroom-popout=1&session=fixture-session-alpha&target=fixture-project-alpha&agent=codex&bypass=1";
        let bravo = "workroom-popout=1&session=fixture-session-bravo&target=fixture-project-alpha&agent=claude&bypass=1";
        let bravo_off = bravo.replace("bypass=1", "bypass=0");
        let open = vec![("workroom-1".to_string(), alpha.to_string()), ("workroom-3".to_string(), bravo.to_string())];
        assert_eq!(pick_workroom_window(&open, "main", alpha).as_deref(), Some("workroom-1"), "the window on that session");
        assert_eq!(pick_workroom_window(&open, "main", &bravo.replace("bravo", "charlie")).as_deref(), Some("workroom-3"), "else the newest");
        assert_eq!(pick_workroom_window(&open, "workroom-1", bravo).as_deref(), Some("workroom-1"), "the asking window first");
        assert_eq!(pick_workroom_window(&open, "main", &bravo_off), None, "never across bypass");
        assert_eq!(pick_workroom_window(&open, "main", &format!("{alpha}&view=browser")), None, "the browser view keeps its own rule");
        assert_eq!(pick_workroom_window(&[], "main", alpha), None);
        assert_eq!(select_session_script(bravo).unwrap(), "window.__agentstozWorkroomSelect={sessionId:'fixture-session-bravo',targetId:'fixture-project-alpha',agent:'claude'};window.dispatchEvent(new CustomEvent('agentstoz-workroom-select',{detail:window.__agentstozWorkroomSelect}))");
        // A browser-view request for a session the reused window no longer shows selects it and asks for the view.
        assert!(select_session_script(&format!("{alpha}&view=browser")).unwrap().starts_with("window.__agentstozWorkroomSelect={sessionId:'fixture-session-alpha',targetId:'fixture-project-alpha',agent:'codex',view:'browser'};"));
        assert!(include_str!("../../src/workroomPopout.ts").contains(&format!("export const WORKROOM_SELECT_PENDING = '{SELECT_PENDING}';")));
        assert!(include_str!("../../src/workroomPopout.ts").contains(&format!("export const WORKROOM_SELECT_EVENT = '{SELECT_EVENT}';")));
    }

    #[test]
    fn dock_reopen_restores_a_hidden_main_window_even_with_a_popout_visible() {
        assert!(should_restore_main_on_reopen(false, false));
        assert!(should_restore_main_on_reopen(true, false), "a visible pop-out must not strand the hidden main window");
        assert!(!should_restore_main_on_reopen(true, true));
    }

    // Desk review 3921 ⑦a: with one session waiting, a Dock click landed on the project list (two steps), not on that session.
    #[test]
    fn dock_reopen_asks_the_main_window_only_with_no_workroom_window_on_screen_and_the_app_not_in_use() {
        // ⑦a: main beside Finder, no Workroom window. Activation raises main; main is asked for the one waiting session.
        assert_eq!(dock_reopen_plan(true, true, false, false), DockReopenPlan { restore_main: false, ask_main: true });
        assert_eq!(dock_reopen_plan(false, false, false, false), DockReopenPlan { restore_main: true, ask_main: true });
        assert_eq!(dock_reopen_plan(true, false, true, false), DockReopenPlan { restore_main: true, ask_main: false },
            "a visible pop-out still brings back the hidden main window, and nothing jumps");
        assert_eq!(dock_reopen_plan(true, true, true, false), DockReopenPlan { restore_main: false, ask_main: false });
        // A window of the app had the keys from before the click: the person may be typing there, so focus stays put.
        assert_eq!(dock_reopen_plan(true, true, false, true), DockReopenPlan { restore_main: false, ask_main: false });
        assert_eq!(dock_reopen_plan(true, false, false, true), DockReopenPlan { restore_main: true, ask_main: false });
    }

    #[test]
    fn only_a_workroom_window_on_screen_counts_for_the_dock() {
        assert!(!workroom_window_shown([("main", true, false)]));
        assert!(!workroom_window_shown([("workroom-1", false, false)]), "hidden, holding browser pages");
        assert!(!workroom_window_shown([("workroom-2", true, true)]), "minimized");
        assert!(!workroom_window_shown([("voice-dock", true, false), ("agentstoz-browser", true, false), ("agentstoz-rooms", true, false)]));
        assert!(workroom_window_shown([("workroom-3", true, false)]));
        assert!(workroom_window_shown([("workroom-1", false, false), ("workroom-3", true, false)]));
    }

    #[test]
    fn a_window_that_had_the_keys_before_the_dock_click_means_the_app_was_in_use() {
        let t0 = Instant::now();
        let mut focus = FocusTrack::default();
        assert!(!focus.in_use(t0), "no window has the keys: the app was behind another app");
        focus.note("main", true, t0);
        assert!(!focus.in_use(t0 + Duration::from_millis(40)), "the keys came with this click's own activation");
        assert!(focus.in_use(t0 + DOCK_REOPEN_FRESH_FOCUS), "main had the keys before the click");
        focus.note("main", false, t0 + Duration::from_secs(5));
        assert!(!focus.in_use(t0 + Duration::from_secs(60)), "the app went behind Finder");
        // Another window takes the keys before the old one reports losing them: the late loss does not clear the new one.
        focus.note("agentstoz-browser", true, t0 + Duration::from_secs(61));
        focus.note("main", false, t0 + Duration::from_secs(61));
        assert!(focus.in_use(t0 + Duration::from_secs(70)), "typing in the browser window");
        focus.note("agentstoz-browser", false, t0 + Duration::from_secs(71));
        assert!(!focus.in_use(t0 + Duration::from_secs(72)));
        assert!(!focus.in_use(t0), "a clock read before the focus never counts as held");
    }

    #[test]
    fn the_dock_event_is_shared_with_the_page_and_reopen_has_one_path() {
        assert_eq!(DOCK_REOPEN_EVENT, "agentstoz-main:dock-reopen");
        assert!(include_str!("../../src/dockReopenAttention.ts").contains(&format!("export const DOCK_REOPEN_EVENT = '{DOCK_REOPEN_EVENT}';")));
        let lib = include_str!("lib.rs");
        assert!(lib.contains("workroom_popout::on_dock_reopen(app_handle, *has_visible_windows)"));
        assert!(lib.contains("workroom_popout::note_window_focus(label, *focused)"));
        assert!(lib.contains("workroom_popout::note_window_focus(label, false)"), "a destroyed window gives the keys back");
        assert!(!lib.contains("workroom_popout::should_restore_main_on_reopen("), "lib.rs keeps no second Reopen rule");
    }

    #[test]
    fn workroom_popout_title_is_clean_and_bounded() {
        assert_eq!(sanitize_workroom_popout_title("A\u{0}\nB  · codex"), "A B · codex");
        assert_eq!(sanitize_workroom_popout_title("   "), "워크룸");
        assert_eq!(sanitize_workroom_popout_title(&"가".repeat(500)).chars().count(), 120);
    }
}
