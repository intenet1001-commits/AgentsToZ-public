//! Tauri 2 plugin around `agentstoz-workroom-browser`, the Chromium (CEF 156) engine the AgentsToZ app embeds.
//!
//! What it gives an app: browser views placed over a rectangle of one of its own windows, one profile folder per
//! `profile`, tabs, back/forward/reload/stop, address navigation and status. What it never gives: AI control (the
//! engine's `lock`/`unlock`), DevTools, cookies, arbitrary scripts or another app's profile. Those safety rules live in
//! the engine (popups, files and downloads stay with the person; only http(s) and about:blank load) and cannot be
//! switched off from here.
//!
//! ```ignore
//! let app = tauri::Builder::default()
//!     .plugin(tauri_plugin_agentstoz_browser::init(tauri_plugin_agentstoz_browser::Config::default()))
//!     .build(tauri::generate_context!())?;
//! let code = app.run_return(|_, _| {});
//! tauri_plugin_agentstoz_browser::shutdown(); // after the event loop, on the main thread
//! std::process::exit(code);
//! ```
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{plugin::{Builder, TauriPlugin}, Manager, Runtime};

/// Operations an app may send. The engine's AI hand-over (`lock`/`unlock`), credential and fixture operations are
/// deliberately absent: an app that wants an AI to drive a page needs the AgentsToZ app's grant flow, not this plugin.
pub const OPERATIONS: &[&str] = &[
    "availability", "open", "status", "frame", "hide", "tabs", "retarget", "close-popups", "close",
    "back", "forward", "reload", "stop", "navigate",
];

#[derive(Clone, Debug)]
pub struct Config {
    /// Folder under the app's data directory that holds every browser profile (mode 0700).
    pub profile_folder: String,
    /// Window labels that may host a browser. Empty: every window of this app.
    pub windows: Vec<String>,
    /// Extra page origins (besides the bundled `tauri:` pages) allowed to call, e.g. the dev server `http://localhost:1420`.
    pub dev_origins: Vec<String>,
}
impl Default for Config {
    fn default() -> Self { Self { profile_folder: "agentstoz-browser".into(), windows: vec![], dev_origins: vec![] } }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request { view: String, operation: String, url: Option<String>, rect: Option<[f64; 4]>, profile: Option<String>, tab: Option<String> }

struct State { config: Config }

/// Whether the calling page is this app's own UI (never a page loaded from the web into the Tauri webview).
fn trusted_caller<R: Runtime>(window: &tauri::WebviewWindow<R>, config: &Config) -> Result<(), String> {
    if !config.windows.is_empty() && !config.windows.iter().any(|label| label == window.label()) {
        return Err("This window may not host a browser.".into());
    }
    let page = window.url().map_err(|e| e.to_string())?;
    let origin = page.origin().ascii_serialization();
    let bundled = page.scheme() == "tauri" || (page.scheme() == "http" && page.host_str() == Some("tauri.localhost"));
    if bundled || config.dev_origins.iter().any(|allowed| allowed.trim_end_matches('/') == origin) { Ok(()) } else { Err("Only this app's own pages may control its browser.".into()) }
}

fn validate(request: &Request) -> Result<(), String> {
    if !OPERATIONS.contains(&request.operation.as_str()) { return Err(format!("Unsupported browser operation: {}", request.operation)); }
    if let Some(url) = &request.url { if url.len() > 8192 { return Err("Address is too long.".into()); } }
    if let Some(rect) = request.rect { if rect.iter().any(|v| !v.is_finite() || v.abs() > 100_000.0) || rect[2] < 0.0 || rect[3] < 0.0 { return Err("Invalid browser frame.".into()); } }
    Ok(())
}

#[tauri::command]
async fn action<R: Runtime>(app: tauri::AppHandle<R>, window: tauri::WebviewWindow<R>, state: tauri::State<'_, State>, request: Request) -> Result<Value, String> {
    trusted_caller(&window, &state.config)?;
    validate(&request)?;
    if request.operation == "availability" { return Ok(json!({ "available": engine::available() })); }
    engine::run(app, window, request).await
}

#[cfg(all(target_os = "macos", feature = "embedded"))]
mod engine {
    use super::*;
    use std::cell::RefCell;
    // The engine lives on the main thread; commands run elsewhere, so whether it started is a process-wide flag.
    thread_local! { pub(super) static ENGINE: RefCell<Option<agentstoz_workroom_browser::Engine>> = const { RefCell::new(None) }; }
    static STARTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    pub fn available() -> bool { STARTED.load(std::sync::atomic::Ordering::SeqCst) }
    pub fn start<R: Runtime>(app: &tauri::AppHandle<R>, folder: &str) -> Result<(), String> {
        let root = app.path().app_data_dir().map_err(|e| e.to_string())?.join(folder);
        let engine = agentstoz_workroom_browser::initialize(&root)?;
        ENGINE.with(|slot| *slot.borrow_mut() = Some(engine));
        STARTED.store(true, std::sync::atomic::Ordering::SeqCst);
        Ok(())
    }
    pub async fn run<R: Runtime>(app: tauri::AppHandle<R>, window: tauri::WebviewWindow<R>, r: Request) -> Result<Value, String> {
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        app.run_on_main_thread(move || {
            let result = window.ns_window().map_err(|e| e.to_string()).and_then(|native| {
                agentstoz_workroom_browser::action(native, window.label(), &r.view, &r.operation, r.url.as_deref(), r.rect, r.profile.as_deref(), r.tab.as_deref())
            });
            let _ = tx.send(result);
        }).map_err(|e| e.to_string())?;
        tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(std::time::Duration::from_secs(10)).map_err(|e| e.to_string())?).await.map_err(|e| e.to_string())?
    }
    pub fn window_has_browsers(label: &str) -> bool { agentstoz_workroom_browser::window_has_browsers(label) }
    pub fn before_exit() { agentstoz_workroom_browser::before_exit(); }
    pub fn shutdown() { STARTED.store(false, std::sync::atomic::Ordering::SeqCst); ENGINE.with(|slot| { if let Some(engine) = slot.borrow_mut().take() { engine.shutdown(); } }); }
}

#[cfg(not(all(target_os = "macos", feature = "embedded")))]
mod engine {
    use super::*;
    pub fn available() -> bool { false }
    pub fn start<R: Runtime>(_: &tauri::AppHandle<R>, _: &str) -> Result<(), String> { Ok(()) }
    pub async fn run<R: Runtime>(_: tauri::AppHandle<R>, _: tauri::WebviewWindow<R>, _: Request) -> Result<Value, String> {
        Err("This app was built without embedded Chromium.".into())
    }
    pub fn window_has_browsers(_: &str) -> bool { false }
    pub fn before_exit() {}
    pub fn shutdown() {}
}

/// Whether a window still holds browser pages (an app may hide such a window instead of closing it, as AgentsToZ does).
pub fn window_has_browsers(label: &str) -> bool { engine::window_has_browsers(label) }

/// Ends Chromium. Call once on the main thread after `App::run_return` returns, before the process exits.
pub fn shutdown() { engine::shutdown(); }

pub fn init<R: Runtime>(config: Config) -> TauriPlugin<R> {
    Builder::new("agentstoz-browser")
        .invoke_handler(tauri::generate_handler![action])
        .setup(move |app, _api| {
            // A missing framework (an unstaged build) leaves the plugin answering "unavailable" instead of failing the app.
            if let Err(error) = engine::start(app, &config.profile_folder) { eprintln!("[agentstoz-browser] {error}"); }
            app.manage(State { config: config.clone() });
            Ok(())
        })
        .on_event(|_app, event| { if let tauri::RunEvent::Exit = event { engine::before_exit(); } })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request(op: &str) -> Request { Request { view: "view-0001".into(), operation: op.into(), url: None, rect: None, profile: None, tab: None } }
    #[test]
    fn ai_and_credential_operations_are_not_offered() {
        for op in ["lock", "unlock", "qa-native-fill", "qa-protect", "devtools", "eval"] { assert!(validate(&request(op)).is_err(), "{op}"); }
        for op in OPERATIONS { assert!(validate(&request(op)).is_ok(), "{op}"); }
    }
    #[test]
    fn frames_must_be_finite_and_non_negative() {
        let mut r = request("frame");
        for bad in [[0.0, 0.0, -1.0, 10.0], [f64::NAN, 0.0, 1.0, 1.0], [0.0, 0.0, 1e9, 1.0]] { r.rect = Some(bad); assert!(validate(&r).is_err()); }
        r.rect = Some([10.0, 20.0, 800.0, 600.0]); assert!(validate(&r).is_ok());
    }
    #[test]
    fn long_addresses_are_refused() { let mut r = request("navigate"); r.url = Some("a".repeat(9000)); assert!(validate(&r).is_err()); }
}
