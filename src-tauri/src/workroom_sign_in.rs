//! Workroom browser sign-in (2026-12-01). An AI that meets a login form may ask; the person fills one saved login.
//!
//! - Off by default on each Mac (`workroom-browser-sign-in.json` in app data). This file is a preference, not a security
//!   boundary: every fill still needs the person's device-owner authentication (Touch ID, or the Mac password) in a system
//!   prompt this command raises, while the person holds the page.
//! - Only a site login saved for every browser profile (`browserProfiles` contains `*`) is used. Values stay native: the
//!   keychain read and the renderer fill never cross Tauri, the WebView, the sidecar or the AI. The answer carries the origin
//!   and a masked account label for the receipt.
//! - The profile is protected (no DevTools for anyone) before the secret is read, and stays protected until
//!   `release_workroom_browser_sign_in` finds no password field still holding a value.
#[cfg(all(target_os = "macos", feature = "embedded-browser"))]
use serde_json::json;
use serde_json::Value;

#[cfg(all(target_os = "macos", feature = "embedded-browser"))]
const SETTING_FILE: &str = "workroom-browser-sign-in.json";

#[cfg(all(target_os = "macos", feature = "embedded-browser"))]
fn setting_path() -> Result<std::path::PathBuf, &'static str> {
    crate::legacy_app_data_dir().map(|dir| dir.join(SETTING_FILE)).map_err(|_| "unavailable")
}

/// `{"version":1,"enabled":true}` and nothing else turns it on. Anything missing, unreadable or malformed is off.
pub(crate) fn setting_enabled(text: Option<&str>) -> bool {
    let Some(value) = text.and_then(|t| serde_json::from_str::<Value>(t).ok()) else { return false };
    value.get("version").and_then(Value::as_u64) == Some(1) && value.get("enabled").and_then(Value::as_bool) == Some(true)
}

#[cfg(all(target_os = "macos", feature = "embedded-browser"))]
fn read_enabled() -> bool {
    setting_path().ok().and_then(|p| std::fs::read_to_string(p).ok()).is_some_and(|t| setting_enabled(Some(&t)))
}

#[cfg(all(target_os = "macos", feature = "embedded-browser"))]
fn write_enabled(enabled: bool) -> Result<(), &'static str> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let path = setting_path()?;
    let dir = path.parent().ok_or("unavailable")?;
    std::fs::create_dir_all(dir).map_err(|_| "unavailable")?;
    let temp = dir.join(format!(".{SETTING_FILE}.{}.tmp", std::process::id()));
    let body = json!({"version":1,"enabled":enabled}).to_string();
    let mut file = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&temp).map_err(|_| "unavailable")?;
    file.write_all(body.as_bytes()).and_then(|_| file.sync_all()).map_err(|_| { let _ = std::fs::remove_file(&temp); "unavailable" })?;
    std::fs::rename(&temp, &path).map_err(|_| { let _ = std::fs::remove_file(&temp); "unavailable" })
}

#[cfg(not(all(target_os = "macos", feature = "embedded-browser")))]
fn read_enabled() -> bool {
    false
}

#[cfg(not(all(target_os = "macos", feature = "embedded-browser")))]
fn write_enabled(_enabled: bool) -> Result<(), &'static str> {
    Err("unavailable")
}

/// The receipt names the account without carrying it: 「ab•••@example.com」, 「ab•••」. Never the whole username.
pub(crate) fn account_label(username: &str) -> String {
    let user = username.trim();
    if user.is_empty() { return String::new(); }
    let (local, domain) = match user.rsplit_once('@') { Some((l, d)) if !l.is_empty() && !d.is_empty() => (l, Some(d)), _ => (user, None) };
    let head: String = local.chars().take(if local.chars().count() > 3 { 2 } else { 1 }).collect();
    let domain = domain.map(|d| d.chars().take(80).collect::<String>());
    match domain { Some(d) => format!("{head}•••@{d}"), None => format!("{head}•••") }
}

fn trusted_app_page(window: &tauri::WebviewWindow) -> bool {
    let Ok(page) = window.url() else { return false };
    let label = window.label();
    (label == "main" || crate::workroom_popout::is_workroom_popout_label(label))
        && crate::browser_keychain::bundled_app_page(&page)
}

fn trusted_window(window: &tauri::WebviewWindow) -> bool {
    trusted_app_page(window) && window.is_focused().unwrap_or(false)
}

/// A Workroom's own session: never the personal browser (its own fill path) and never a Chrome-linked profile.
fn workroom_session(label: &str, session: &str) -> bool {
    session != "agentstoz-browser-hub"
        && crate::workroom_browser::personal_space_profile(session).is_none()
        && crate::workroom_browser::browser_profile_scope(label, session, None)
}

/// Read (no argument) or set this Mac's choice. Setting it is the person's: only the focused app window may.
#[tauri::command]
pub async fn workroom_browser_sign_in_setting(window: tauri::WebviewWindow, enabled: Option<bool>) -> Result<bool, &'static str> {
    if let Some(next) = enabled {
        if !trusted_window(&window) { return Err("unavailable"); }
        tauri::async_runtime::spawn_blocking(move || write_enabled(next)).await.map_err(|_| "unavailable")??;
        return Ok(next);
    }
    let page = window.url().map_err(|_| "unavailable")?;
    if !crate::browser_keychain::bundled_app_page(&page) { return Err("unavailable"); }
    tauri::async_runtime::spawn_blocking(read_enabled).await.map_err(|_| "unavailable")
}

/// The keychain's refusal, as the bar names it (r10). The bridge answers `profile-not-approved` for an entry that is not saved
/// for every profile (`*`) or holds no usable password: 「개인 프로필에만 저장」. `invalid` is a bad origin, not a scope.
pub(crate) fn keychain_refusal(code: &'static str) -> &'static str {
    match code { "missing" => "not-saved", "profile-not-approved" => "not-shared", "invalid" => "unavailable", other => other }
}

/// One fill, for the page the person holds now. Fixed outcome codes only; never a username or password.
#[tauri::command]
pub async fn fill_workroom_browser_sign_in(app: tauri::AppHandle, window: tauri::WebviewWindow, session_id: String) -> Result<Value, &'static str> {
    if !trusted_app_page(&window) || !workroom_session(window.label(), &session_id) { return Err("unavailable"); }
    if !window.is_focused().unwrap_or(false) { return Err("window-inactive"); }
    if !tauri::async_runtime::spawn_blocking(read_enabled).await.map_err(|_| "unavailable")? { return Err("off"); }
    #[cfg(all(target_os = "macos", feature = "embedded-browser"))]
    {
        use agentstoz_workroom_browser::credential_fill::{self, Outcome};
        use crate::account_vault_use::main_call;
        use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
        let label = window.label().to_owned();
        let (tab, origin, profile) = {
            let (label, session) = (label.clone(), session_id.clone());
            main_call(&app, move || {
                let tab = credential_fill::visible_tab(&label, &session)?;
                let (origin, profile) = credential_fill::site_identity(&label, &session, &tab)?;
                Ok::<_, &'static str>((tab, origin, profile))
            }).await??
        };
        // Device-owner authentication for this one fill, then the saved login for exactly this origin.
        let wall_deadline = (SystemTime::now() + Duration::from_secs(60)).duration_since(UNIX_EPOCH).map_err(|_| "unavailable")?.as_millis() as u64;
        let auth_origin = origin.clone();
        let (username, password) = tauri::async_runtime::spawn_blocking(move || {
            crate::browser_keychain::approve_site_field(&auth_origin, wall_deadline)?;
            let password = crate::browser_keychain::read_workroom_site_field(&auth_origin, false).map_err(keychain_refusal)?;
            // A login saved without a username fills the password alone.
            let username = crate::browser_keychain::read_workroom_site_field(&auth_origin, true).unwrap_or_default();
            Ok::<_, &'static str>((username, password))
        }).await.map_err(|_| "unavailable")??;
        let account = account_label(username.as_str());
        let deadline = Instant::now() + Duration::from_secs(25);
        {
            let (label, session, tab, expected) = (label.clone(), session_id.clone(), tab.clone(), (origin.clone(), profile.clone()));
            main_call(&app, move || {
                if credential_fill::site_identity(&label, &session, &tab)? != expected { return Err("wrong-origin"); }
                credential_fill::protect(&label, &session, Some(&tab)).map_err(|e| crate::browser_protect_error::protect_error_code(&e))
            }).await??;
        }
        // Wait for the protection to take hold and for the person to click into the username or password field.
        loop {
            if Instant::now() >= deadline {
                return Err(if window.is_focused().unwrap_or(false) { "human-turn" } else { "window-inactive" });
            }
            let (label, session, tab, expected) = (label.clone(), session_id.clone(), tab.clone(), (origin.clone(), profile.clone()));
            let ready = main_call(&app, move || match credential_fill::site_identity(&label, &session, &tab) {
                Ok(value) if value == expected => Ok(credential_fill::ready(&label, &session, Some(&tab)) && credential_fill::current_origin(&label, &session, Some(&tab)).is_ok_and(|o| o == expected.0)),
                _ => Err("wrong-origin"),
            }).await??;
            if ready { break; }
            tauri::async_runtime::spawn_blocking(|| std::thread::sleep(Duration::from_millis(200))).await.map_err(|_| "unavailable")?;
        }
        let receiver = {
            let (label, session, tab, origin) = (label.clone(), session_id.clone(), tab.clone(), origin.clone());
            let (user, pass) = (zeroize::Zeroizing::new(username.as_str().to_owned()), zeroize::Zeroizing::new(password.as_str().to_owned()));
            main_call(&app, move || credential_fill::begin_sign_in(&label, &session, Some(&tab), &origin, user.as_str().to_owned(), pass.as_str().to_owned(), deadline)).await??
        };
        drop((username, password));
        return match tauri::async_runtime::spawn_blocking(move || receiver.recv_timeout(Duration::from_secs(10))).await.map_err(|_| "unavailable")? {
            Ok(Outcome::Filled) => Ok(json!({"outcome":"filled","origin":origin,"account":account,"tab":tab})),
            Ok(Outcome::Refused) => Err("human-turn"),
            _ => Err("unknown"),
        };
    }
    #[cfg(not(all(target_os = "macos", feature = "embedded-browser")))]
    { let _ = app; Err("unavailable") }
}

/// After a fill: lift the protection only when no password field of that tab holds a value and the filled password is in no
/// field or text of the page any more (the person submitted, the page moved on or cleared it). `held` means it is still
/// there; nothing changes then. r10: also the step before every ordinary 「AI에게 넘기기」 of a page with a sign-in (native
/// `lock` refuses a protected profile). Without `tab` it checks the tab that keeps the password, else the visible one.
#[tauri::command]
pub async fn release_workroom_browser_sign_in(app: tauri::AppHandle, window: tauri::WebviewWindow, session_id: String, tab: Option<String>) -> Result<&'static str, &'static str> {
    let Ok(page) = window.url() else { return Err("unavailable") };
    let label = window.label().to_owned();
    if !(label == "main" || crate::workroom_popout::is_workroom_popout_label(&label)) || !crate::browser_keychain::bundled_app_page(&page) || !workroom_session(&label, &session_id) { return Err("unavailable"); }
    #[cfg(all(target_os = "macos", feature = "embedded-browser"))]
    {
        use agentstoz_workroom_browser::credential_fill::{self, Outcome};
        use crate::account_vault_use::main_call;
        use std::time::{Duration, Instant};
        let tab = match tab {
            Some(tab) => tab,
            None => {
                let (label, session) = (label.clone(), session_id.clone());
                match main_call(&app, move || credential_fill::sign_in_tab(&label, &session).map_or_else(|| credential_fill::visible_tab(&label, &session), Ok)).await? {
                    Ok(tab) => tab,
                    // No single visible tab and none keeps a password: nothing of this Workroom is protected by a sign-in.
                    Err(_) => return Err("not-protected"),
                }
            }
        };
        let receiver = {
            let (label, session, tab) = (label.clone(), session_id.clone(), tab.clone());
            main_call(&app, move || credential_fill::begin_clear_check(&label, &session, Some(&tab), Instant::now() + Duration::from_secs(5))).await?.map_err(|e| if e == "not-protected" { "not-protected" } else if e == "loading" { "loading" } else { "held" })?
        };
        return match tauri::async_runtime::spawn_blocking(move || receiver.recv_timeout(Duration::from_secs(6))).await.map_err(|_| "unavailable")? {
            Ok(Outcome::Filled) => {
                main_call(&app, move || credential_fill::release_protection(&label, &session_id, Some(&tab))).await??;
                Ok("released")
            }
            _ => Err("held"),
        };
    }
    #[cfg(not(all(target_os = "macos", feature = "embedded-browser")))]
    { let _ = (app, tab); Err("unavailable") }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_setting_is_off_unless_exactly_enabled() {
        assert!(!setting_enabled(None));
        assert!(!setting_enabled(Some("")));
        assert!(!setting_enabled(Some("{\"enabled\":true}")));
        assert!(!setting_enabled(Some("{\"version\":1,\"enabled\":\"true\"}")));
        assert!(!setting_enabled(Some("{\"version\":2,\"enabled\":true}")));
        assert!(!setting_enabled(Some("{\"version\":1,\"enabled\":false}")));
        assert!(setting_enabled(Some("{\"version\":1,\"enabled\":true}")));
    }
    #[cfg(not(all(target_os = "macos", feature = "embedded-browser")))]
    #[test]
    fn unsupported_builds_keep_saved_sign_in_off() {
        assert!(!read_enabled());
        assert_eq!(write_enabled(true), Err("unavailable"));
        assert_eq!(write_enabled(false), Err("unavailable"));
    }

    #[test]
    fn an_account_label_never_carries_the_whole_username() {
        assert_eq!(account_label(""), "");
        assert_eq!(account_label("abcdef@example.com"), "ab•••@example.com");
        assert_eq!(account_label("bob"), "b•••");
        assert_eq!(account_label("x@y.z"), "x•••@y.z");
        assert_eq!(account_label("  longname  "), "lo•••");
        for user in ["abcdef@example.com", "longname", "bob"] { assert!(!account_label(user).contains(user)); }
    }
    #[test]
    fn the_workroom_scope_matches_only_logins_saved_for_every_profile() {
        assert!(!crate::workroom_browser::valid_personal_profile(crate::browser_keychain::WORKROOM_SITE_SCOPE));
        assert_ne!(crate::browser_keychain::WORKROOM_SITE_SCOPE, "*");
    }
    #[test]
    fn a_login_saved_for_personal_profiles_only_is_named_as_such() {
        // r10: the bridge's Invalid (6) for a login without `*` arrives as profile-not-approved.
        assert_eq!(keychain_refusal("profile-not-approved"), "not-shared");
        assert_eq!(keychain_refusal("missing"), "not-saved");
        assert_eq!(keychain_refusal("invalid"), "unavailable");
        for code in ["busy", "unavailable", "cancelled"] { assert_eq!(keychain_refusal(code), code); }
    }
    #[test]
    fn workroom_sign_in_never_runs_in_the_personal_browser() {
        assert!(!workroom_session("main", "agentstoz-browser-hub"));
        assert!(!workroom_session("main", "agentstoz-browser-hub--chrome-linked-1--0123456789abcdef0123456789abcdef"));
        assert!(workroom_session("main", "workroom-test"));
    }
}
