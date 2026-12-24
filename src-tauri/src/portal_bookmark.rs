//! 「북마크에 추가」 from the built-in browser (2026-11-20, the person's request: the browser should add the page it shows
//! to the bookmarks page). The bookmarks page (src/PortalManager.tsx) owns `portal.json` and saves it whole; this module
//! adds one web item to the same file, under the same lock (`portal.json.lock`), through the same write path as
//! `save_portal` (local metadata, device identity, atomic rename), and then tells every window with `portal-changed`.
//!
//! Since 2026-11-23 the star opens a small panel, as in Chrome: the page is saved at once, and the panel can rename it,
//! move it to another category or remove it again. The browser edits or removes only **the bookmark of the page on
//! screen**: each call names the item id and the page address, and the item must still have that address.
//!
//! Three rules keep the two writers from undoing each other:
//! - Every browser change emits `portal-changed` with a `reason` (`browser-bookmark`, `browser-bookmark-update`,
//!   `browser-bookmark-remove`) and the item id. The bookmarks page applies that one item to what it holds, so its next
//!   save carries the change instead of the copy it had.
//! - A bookmarks page that saves from an older copy names the item ids it has seen (`knownItemIds`). An item in the file
//!   that it never saw — one the browser added meanwhile — is kept (`keep_unseen_items`). An item it saw and left out
//!   was removed on purpose and stays removed.
//! - The browser never touches the cloud delete queue. On the desktop the bookmarks page does not queue deletes either;
//!   a removal reaches the cloud the same way the page's own does.
use serde_json::{json, Value};
use std::{collections::HashSet, io::Read, path::Path};
use tauri::Emitter;

pub(crate) const PORTAL_CHANGED_EVENT: &str = "portal-changed";
const URL_MAX: usize = 2048;
const NAME_MAX: usize = 200;
const CHROME_BOOKMARK_FILE_MAX: u64 = 8 * 1024 * 1024;
const CHROME_BOOKMARK_ENTRY_MAX: usize = 8_000;

/// Only an http(s) address with a host and no user name or password is bookmarked. Returns its canonical form.
pub(crate) fn bookmark_url(raw: &str) -> Result<tauri::Url, String> {
    let raw = raw.trim();
    if raw.is_empty() || raw.len() > URL_MAX {
        return Err("북마크할 페이지 주소가 없습니다.".into());
    }
    let url = tauri::Url::parse(raw).map_err(|_| "북마크할 수 있는 웹 주소가 아닙니다.".to_string())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().map_or(true, str::is_empty) {
        return Err("http 또는 https 웹 페이지만 북마크할 수 있습니다.".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("사용자 이름이나 비밀번호가 들어 있는 주소는 북마크하지 않습니다.".into());
    }
    if url.as_str().len() > URL_MAX {
        return Err("주소가 너무 깁니다.".into());
    }
    Ok(url)
}

/// What a stored bookmark's address compares as. Older items may hold an address typed without a scheme.
fn compare_key(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    let parsed = tauri::Url::parse(raw).ok().or_else(|| (!raw.contains("://")).then(|| tauri::Url::parse(&format!("https://{raw}")).ok()).flatten())?;
    matches!(parsed.scheme(), "http" | "https").then(|| parsed.to_string())
}

/// A name with control characters and runs of spaces removed, at most `NAME_MAX` characters; empty when nothing is left.
fn clean_name(raw: &str) -> String {
    let cleaned: String = raw.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(NAME_MAX).collect()
}

/// The page title, cleaned, or the host without `www.`.
fn bookmark_name(title: Option<&str>, url: &tauri::Url) -> String {
    let name = clean_name(title.unwrap_or(""));
    if !name.is_empty() {
        return name;
    }
    let host = url.host_str().unwrap_or_default();
    host.strip_prefix("www.").unwrap_or(host).to_string()
}

/// The categories as the bookmarks page orders them: by `order`, then id. Returned to the star's panel to choose from.
pub(crate) fn categories_of(portal: &Value) -> Vec<Value> {
    let mut categories: Vec<(f64, String, String)> = portal
        .get("categories")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|category| {
            let id = category.get("id")?.as_str()?.to_string();
            let name = category.get("name").and_then(Value::as_str).unwrap_or_default().to_string();
            (!id.is_empty()).then(|| (category.get("order").and_then(Value::as_f64).unwrap_or(0.0), id, name))
        })
        .collect();
    categories.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.1.cmp(&b.1)));
    categories.into_iter().map(|(_, id, name)| json!({ "id": id, "name": name })).collect()
}

/// A category the caller named, when the file has it; otherwise none (the bookmarks page's 「미분류」). Until 11-23 a
/// new bookmark went into the first category, so pages landed in 「AI 도구」 without the person choosing it.
fn chosen_category(portal: &Value, wanted: Option<&str>) -> String {
    let wanted = wanted.unwrap_or("").trim();
    if wanted.is_empty() {
        return String::new();
    }
    let exists = categories_of(portal).iter().any(|category| category["id"].as_str() == Some(wanted));
    if exists { wanted.to_string() } else { String::new() }
}

/// The web item whose address is this one, if any.
fn find_bookmark<'a>(portal: &'a Value, url: &tauri::Url) -> Option<&'a Value> {
    let wanted = url.to_string();
    portal.get("items")?.as_array()?.iter().find(|item| {
        item.get("type").and_then(Value::as_str) == Some("web")
            && item.get("url").and_then(Value::as_str).and_then(compare_key).as_deref() == Some(wanted.as_str())
    })
}

fn summary(item: &Value) -> Value {
    json!({
        "id": item.get("id").and_then(Value::as_str).unwrap_or_default(),
        "name": item.get("name").and_then(Value::as_str).unwrap_or_default(),
        "category": item.get("category").and_then(Value::as_str).unwrap_or_default(),
    })
}

/// The web item with this id, when it still has the address of the page on screen. The browser edits nothing else.
fn page_bookmark_index(portal: &Value, id: &str, url: &tauri::Url) -> Result<usize, String> {
    let wanted = url.to_string();
    let items = portal.get("items").and_then(Value::as_array).ok_or("북마크를 찾지 못했습니다.")?;
    items
        .iter()
        .position(|item| {
            item.get("id").and_then(Value::as_str) == Some(id)
                && item.get("type").and_then(Value::as_str) == Some("web")
                && item.get("url").and_then(Value::as_str).and_then(compare_key).as_deref() == Some(wanted.as_str())
        })
        .ok_or_else(|| "이 페이지의 북마크를 찾지 못했습니다. 북마크 페이지에서 바뀌었을 수 있습니다.".to_string())
}

/// Renames the page's bookmark and/or moves it to another category (`""` is 「미분류」). A name that cleans to nothing
/// keeps the old one; an unknown category is refused rather than dropping the bookmark out of every category.
pub(crate) fn update_bookmark(portal: &mut Value, id: &str, url: &tauri::Url, name: Option<&str>, category: Option<&str>) -> Result<Value, String> {
    let category = match category {
        Some(raw) => {
            let raw = raw.trim();
            if !raw.is_empty() && chosen_category(portal, Some(raw)).is_empty() {
                return Err("그 카테고리가 없습니다. 북마크 페이지에서 지워졌을 수 있습니다.".into());
            }
            Some(raw.to_string())
        }
        None => None,
    };
    let index = page_bookmark_index(portal, id, url)?;
    let item = portal["items"].get_mut(index).and_then(Value::as_object_mut).ok_or("북마크 형식이 객체가 아닙니다.")?;
    if let Some(name) = name.map(clean_name).filter(|name| !name.is_empty()) {
        item.insert("name".into(), Value::String(name));
    }
    if let Some(category) = category {
        item.insert("category".into(), Value::String(category));
    }
    Ok(summary(&Value::Object(item.clone())))
}

/// Removes the page's bookmark (「삭제」 in the star's panel). Returns what was removed.
pub(crate) fn remove_bookmark(portal: &mut Value, id: &str, url: &tauri::Url) -> Result<Value, String> {
    let index = page_bookmark_index(portal, id, url)?;
    let items = portal.get_mut("items").and_then(Value::as_array_mut).ok_or("portal.json의 items가 목록이 아닙니다.")?;
    Ok(summary(&items.remove(index)))
}

fn new_item_id() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|error| format!("북마크 식별자를 만들지 못했습니다: {error}"))?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    Ok(format!("{}-{}-{}-{}-{}", &hex[0..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..32]))
}

/// `new Date().toISOString()`, as the bookmarks page writes `createdAt`.
fn now_iso() -> String {
    use chrono::{Datelike, Timelike};
    let now = chrono::Utc::now();
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        now.year(), now.month(), now.day(), now.hour(), now.minute(), now.second(), now.timestamp_subsec_millis(),
    )
}

pub(crate) enum Added {
    Exists(Value),
    Added(Value),
}

/// Adds the page to `portal` unless an item already has its address. Pure apart from the id and the clock it is given.
/// `category` is the panel's last choice; an unknown or missing one files the bookmark under 「미분류」.
pub(crate) fn add_bookmark(portal: &mut Value, url: &tauri::Url, title: Option<&str>, category: Option<&str>, id: String, created_at: String) -> Result<Added, String> {
    if let Some(existing) = find_bookmark(portal, url) {
        return Ok(Added::Exists(summary(existing)));
    }
    let category = chosen_category(portal, category);
    insert_bookmark(portal, url, title, &category, id, &created_at).map(Added::Added)
}

fn insert_bookmark(portal: &mut Value, url: &tauri::Url, title: Option<&str>, category: &str, id: String, created_at: &str) -> Result<Value, String> {
    let item = json!({
        "id": id,
        "name": bookmark_name(title, url),
        "type": "web",
        "url": url.to_string(),
        "category": category,
        "pinned": false,
        "visitCount": 0,
        "createdAt": created_at,
    });
    let object = portal.as_object_mut().ok_or("portal.json 형식이 객체가 아닙니다.")?;
    let items = object.entry("items").or_insert_with(|| Value::Array(Vec::new()));
    let items = items.as_array_mut().ok_or("portal.json의 items가 목록이 아닙니다.")?;
    let added = summary(&item);
    items.push(item);
    Ok(added)
}

fn chrome_bookmark_entries(document: &Value) -> Result<Vec<(tauri::Url, &str)>, String> {
    let roots = document.get("roots").and_then(Value::as_object).ok_or("Chrome 북마크 형식을 읽지 못했습니다.")?;
    let mut pending = roots.values().rev().collect::<Vec<_>>();
    let mut entries = Vec::new();
    let mut visited = 0;
    while let Some(node) = pending.pop() {
        visited += 1;
        if visited > CHROME_BOOKMARK_ENTRY_MAX || pending.len() > CHROME_BOOKMARK_ENTRY_MAX {
            return Err("Chrome 북마크 목록이 한 번에 가져올 수 있는 크기를 넘었습니다.".into());
        }
        if let Some(children) = node.get("children").and_then(Value::as_array) {
            pending.extend(children.iter().rev());
        }
        if node.get("type").and_then(Value::as_str) != Some("url") {
            continue;
        }
        let Some(url) = node.get("url").and_then(Value::as_str).and_then(|raw| bookmark_url(raw).ok()) else { continue };
        // Authentication callback URLs, copied tokens and password-reset fragments are not bookmarks to migrate.
        if url.fragment().is_some_and(|fragment| fragment.contains('=')) || url.query_pairs().any(|(key, _)| {
            matches!(key.to_ascii_lowercase().as_str(), "token" | "access_token" | "refresh_token" | "id_token" |
                "code" | "password" | "session" | "api_key" | "key" | "signature")
        }) {
            continue;
        }
        entries.push((url, node.get("name").and_then(Value::as_str).unwrap_or("")));
    }
    Ok(entries)
}

fn read_chrome_bookmark_document(root: &Path, directory: &str) -> Result<Value, String> {
    let unavailable = "Chrome 프로필의 북마크를 읽지 못했습니다. Chrome에서 프로필을 확인한 뒤 다시 시도하세요.";
    let canonical = root.canonicalize().map_err(|_| unavailable)?;
    let expected_profile = canonical.join(directory);
    let profile = root.join(directory).canonicalize().map_err(|_| unavailable)?;
    if profile != expected_profile || !profile.is_dir() {
        return Err(unavailable.into());
    }
    let file = profile.join("Bookmarks");
    let metadata = file.symlink_metadata().map_err(|_| unavailable)?;
    if !metadata.file_type().is_file() || file.canonicalize().map_err(|_| unavailable)? != file {
        return Err(unavailable.into());
    }
    let mut source = Vec::new();
    std::fs::File::open(file).map_err(|_| unavailable)?.take(CHROME_BOOKMARK_FILE_MAX + 1)
        .read_to_end(&mut source).map_err(|_| unavailable)?;
    if source.len() as u64 > CHROME_BOOKMARK_FILE_MAX {
        return Err("Chrome 북마크 파일이 한 번에 가져올 수 있는 크기를 넘었습니다.".into());
    }
    serde_json::from_slice(&source).map_err(|_| "Chrome 북마크 형식을 읽지 못했습니다. 잠시 뒤 다시 시도하세요.".into())
}

fn apply_chrome_bookmarks(portal: &mut Value, entries: Vec<(tauri::Url, &str)>, checked_at: &str) -> Result<(usize, usize), String> {
    let mut present: HashSet<String> = portal.get("items").and_then(Value::as_array).into_iter().flatten()
        .filter(|item| item.get("type").and_then(Value::as_str) == Some("web"))
        .filter_map(|item| item.get("url")?.as_str().and_then(compare_key))
        .collect();
    let mut added = 0;
    let mut duplicate = 0;
    for (url, title) in entries {
        if present.insert(url.to_string()) {
            insert_bookmark(portal, &url, Some(title), "", new_item_id()?, checked_at)?;
            added += 1;
        } else {
            duplicate += 1;
        }
    }
    Ok((added, duplicate))
}

/// `save_portal` from a bookmarks page that names the ids it has seen: an item in the file it never saw is kept.
pub(crate) fn keep_unseen_items(data: &mut Value, current: Option<&Value>, known: &[String]) {
    let Some(current_items) = current.and_then(|value| value.get("items")).and_then(Value::as_array) else { return };
    let Some(items) = data.get_mut("items").and_then(Value::as_array_mut) else { return };
    let known: std::collections::HashSet<&str> = known.iter().map(String::as_str).collect();
    let present: std::collections::HashSet<String> = items.iter().filter_map(|item| item.get("id")?.as_str().map(str::to_string)).collect();
    for item in current_items {
        let Some(id) = item.get("id").and_then(Value::as_str) else { continue };
        if !id.is_empty() && !known.contains(id) && !present.contains(id) {
            items.push(item.clone());
        }
    }
}

/// The windows that show a built-in browser, on the app's own page — the same callers `workroom_browser_native` takes.
fn trusted_caller(window: &tauri::WebviewWindow) -> Result<(), String> {
    let page = window.url().map_err(|e| e.to_string())?;
    let label = window.label();
    let window_ok = label == "main" || label == crate::browser_window::LABEL || crate::workroom_popout::is_workroom_popout_label(label);
    let page_ok = page.scheme() == "tauri" || page.scheme() == "http" && page.host_str() == Some("localhost") && page.port() == Some(9000);
    if window_ok && page_ok { Ok(()) } else { Err("Trusted local Workroom required.".into()) }
}

fn read_portal(file: &std::path::Path) -> Result<Value, String> {
    if !file.exists() {
        return Ok(json!({ "items": [], "categories": [] }));
    }
    let content = std::fs::read_to_string(file).map_err(|e| e.to_string())?;
    let value: Value = serde_json::from_str(&content).map_err(|e| format!("portal.json을 읽지 못했습니다: {e}"))?;
    if value.is_object() { Ok(value) } else { Err("portal.json 형식이 객체가 아닙니다.".into()) }
}

/// Whether the page on screen is bookmarked (the star in the address bar), and the categories its panel offers.
#[tauri::command]
pub(crate) async fn portal_bookmark_status(app: tauri::AppHandle, window: tauri::WebviewWindow, url: String) -> Result<Value, String> {
    trusted_caller(&window)?;
    let Ok(url) = bookmark_url(&url) else { return Ok(json!({ "bookmarkable": false, "bookmarked": false })) };
    tauri::async_runtime::spawn_blocking(move || {
        let app_data_dir = crate::ensure_app_data_dir(&app)?;
        let _lock = crate::acquire_portal_file_lock(&app_data_dir)?;
        let portal = read_portal(&app_data_dir.join("portal.json"))?;
        let categories = categories_of(&portal);
        Ok(match find_bookmark(&portal, &url) {
            Some(item) => json!({ "bookmarkable": true, "bookmarked": true, "item": summary(item), "categories": categories }),
            None => json!({ "bookmarkable": true, "bookmarked": false, "categories": categories }),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// One read-modify-write of `portal.json` under its lock; `change` returns the result and whether to write.
async fn change_portal(app: tauri::AppHandle, change: impl FnOnce(&mut Value) -> Result<(Value, bool), String> + Send + 'static) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
        let app_data_dir = crate::ensure_app_data_dir(&app)?;
        let _lock = crate::acquire_portal_file_lock(&app_data_dir)?;
        let mut portal = read_portal(&app_data_dir.join("portal.json"))?;
        let (mut outcome, write) = change(&mut portal)?;
        if write {
            crate::write_portal_locked(&app_data_dir, portal.clone())?;
        }
        outcome["categories"] = Value::Array(categories_of(&portal));
        Ok(outcome)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn announce(app: &tauri::AppHandle, reason: &str, id: &Value) {
    let _ = app.emit(PORTAL_CHANGED_EVENT, json!({ "reason": reason, "id": id }));
}

/// A refresh reads one discovered Chrome profile and adds only missing addresses to the shared bookmarks.
#[tauri::command]
pub(crate) async fn portal_refresh_chrome_bookmarks(app: tauri::AppHandle, window: tauri::WebviewWindow, profile_id: String) -> Result<Value, String> {
    trusted_caller(&window)?;
    if !window.is_focused().unwrap_or(false) || profile_id.len() > 128 {
        return Err("AgentsToZ 브라우저 창에서 Chrome 프로필을 선택해 주세요.".into());
    }
    let outcome = change_portal(app.clone(), move |portal| {
        let root = crate::chrome_user_data_dir().ok_or("이 기기의 Chrome 프로필을 찾지 못했습니다.")?;
        let profile = crate::discover_chrome_profiles_at(&root).into_iter().find(|profile| profile.id == profile_id)
            .ok_or("Chrome 프로필 목록에서 선택한 프로필을 찾지 못했습니다.")?;
        let document = read_chrome_bookmark_document(&root, &profile.profile_directory)?;
        let entries = chrome_bookmark_entries(&document)?;
        let checked_at = now_iso();
        let (added, duplicate) = apply_chrome_bookmarks(portal, entries, &checked_at)?;
        Ok((json!({ "added": added, "duplicates": duplicate, "checkedAt": checked_at }), added > 0))
    }).await?;
    if outcome["added"].as_u64().unwrap_or_default() > 0 {
        announce(&app, "chrome-bookmark-refresh", &Value::Null);
    }
    Ok(outcome)
}

/// 「북마크에 추가」: adds the page, or reports the bookmark that already has its address.
#[tauri::command]
pub(crate) async fn portal_add_bookmark(app: tauri::AppHandle, window: tauri::WebviewWindow, url: String, title: Option<String>, category: Option<String>) -> Result<Value, String> {
    trusted_caller(&window)?;
    let url = bookmark_url(&url)?;
    let id = new_item_id()?;
    let outcome = change_portal(app.clone(), move |portal| {
        Ok(match add_bookmark(portal, &url, title.as_deref(), category.as_deref(), id, now_iso())? {
            Added::Exists(item) => (json!({ "status": "exists", "item": item }), false),
            Added::Added(item) => (json!({ "status": "added", "item": item }), true),
        })
    })
    .await?;
    if outcome.get("status").and_then(Value::as_str) == Some("added") {
        announce(&app, "browser-bookmark", &outcome["item"]["id"]);
    }
    Ok(outcome)
}

/// The star's panel: rename the page's bookmark and/or move it to another category.
#[tauri::command]
pub(crate) async fn portal_update_bookmark(app: tauri::AppHandle, window: tauri::WebviewWindow, id: String, url: String, name: Option<String>, category: Option<String>) -> Result<Value, String> {
    trusted_caller(&window)?;
    let url = bookmark_url(&url)?;
    let outcome = change_portal(app.clone(), move |portal| {
        let item = update_bookmark(portal, &id, &url, name.as_deref(), category.as_deref())?;
        Ok((json!({ "status": "updated", "item": item }), true))
    })
    .await?;
    announce(&app, "browser-bookmark-update", &outcome["item"]["id"]);
    Ok(outcome)
}

/// The star's panel: 「삭제」 removes the page's bookmark again.
#[tauri::command]
pub(crate) async fn portal_remove_bookmark(app: tauri::AppHandle, window: tauri::WebviewWindow, id: String, url: String) -> Result<Value, String> {
    trusted_caller(&window)?;
    let url = bookmark_url(&url)?;
    let outcome = change_portal(app.clone(), move |portal| {
        let item = remove_bookmark(portal, &id, &url)?;
        Ok((json!({ "status": "removed", "item": item }), true))
    })
    .await?;
    announce(&app, "browser-bookmark-remove", &outcome["item"]["id"]);
    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chrome_refresh_adds_new_addresses_and_preserves_local_changes() {
        let mut portal = json!({ "items": [
            { "id": "local", "type": "web", "url": "https://example.org/", "name": "My title", "category": "reading" }
        ] });
        let fixture = json!({ "roots": {
            "bookmark_bar": { "type": "folder", "children": [
                { "type": "url", "name": "Chrome title", "url": "https://example.org" },
                { "type": "folder", "children": [
                    { "type": "url", "name": "New page", "url": "https://example.net/page" },
                    { "type": "url", "name": "Duplicate", "url": "https://example.net/page" },
                    { "type": "url", "name": "Callback", "url": "https://example.net/?code=fixture" },
                    { "type": "url", "name": "Local file", "url": "file:///tmp/fixture" }
                ] }
            ] }
        } });
        let when = "2026-12-03T00:00:00.000Z";
        assert_eq!(apply_chrome_bookmarks(&mut portal, chrome_bookmark_entries(&fixture).unwrap(), when).unwrap(), (1, 2));
        assert_eq!(portal["items"][0]["name"], "My title");
        assert_eq!(portal["items"][0]["category"], "reading");
        assert_eq!(portal["items"][1]["name"], "New page");
        let previous = portal.clone();
        assert_eq!(apply_chrome_bookmarks(&mut portal, chrome_bookmark_entries(&fixture).unwrap(), when).unwrap(), (0, 3));
        assert_eq!(portal, previous);
        assert!(chrome_bookmark_entries(&json!({ "wrong": [] })).is_err());
    }

    #[test]
    fn chrome_bookmarks_are_read_for_the_exact_profile() {
        let fixture = std::env::temp_dir().join(new_item_id().unwrap());
        for (name, address) in [("Default", "https://example.com/"), ("Profile 2", "https://example.org/")] {
            let path = fixture.join(name);
            std::fs::create_dir_all(&path).unwrap();
            std::fs::write(path.join("Bookmarks"), json!({ "roots": { "bookmark_bar": {
                "type": "folder", "children": [{ "type": "url", "url": address }]
            } } }).to_string()).unwrap();
            let document = read_chrome_bookmark_document(&fixture, name).unwrap();
            assert_eq!(chrome_bookmark_entries(&document).unwrap()[0].0.as_str(), address);
        }
        let default_file = fixture.join("Default").join("Bookmarks");
        std::fs::write(default_file, b"{").unwrap();
        assert!(read_chrome_bookmark_document(&fixture, "Default").is_err());
        assert!(read_chrome_bookmark_document(&fixture, "Profile 2").is_ok());
        std::fs::remove_dir_all(fixture).unwrap();
    }

    fn url(raw: &str) -> tauri::Url { bookmark_url(raw).unwrap() }

    #[test]
    fn only_plain_http_pages_are_bookmarked() {
        assert_eq!(url("https://Example.com").as_str(), "https://example.com/");
        assert_eq!(url("  http://localhost:5173/app?x=1#top ").as_str(), "http://localhost:5173/app?x=1#top");
        for raw in ["", "about:blank", "file:///etc/hosts", "chrome://settings", "javascript:alert(1)", "data:text/html,hi", "https://user:pw@example.com/", "https://user@example.com/", "ftp://example.com/"] {
            assert!(bookmark_url(raw).is_err(), "{raw:?}");
        }
        assert!(bookmark_url(&format!("https://example.com/{}", "a".repeat(URL_MAX))).is_err());
    }

    #[test]
    fn adds_once_in_the_chosen_category_and_finds_old_scheme_less_items() {
        let mut portal = json!({
            "items": [{ "id": "old", "name": "Old", "type": "web", "url": "news.example.org", "category": "b", "pinned": true, "visitCount": 3 }],
            "categories": [{ "id": "z", "name": "Z", "order": 2 }, { "id": "b", "name": "B", "order": 0 }, { "id": "a", "name": "A", "order": 0 }],
            "deviceId": "keep-me",
        });
        let Added::Added(added) = add_bookmark(&mut portal, &url("https://example.com/docs"), Some("  Docs\n\t page "), Some("b"), "id-1".into(), "2026-11-20T00:00:00.000Z".into()).unwrap() else { panic!("not added") };
        assert_eq!(added, json!({ "id": "id-1", "name": "Docs page", "category": "b" }));
        let item = &portal["items"][1];
        assert_eq!(item["category"], "b");
        assert_eq!(item["type"], "web");
        assert_eq!(item["url"], "https://example.com/docs");
        assert_eq!(item["pinned"], false);
        assert_eq!(item["visitCount"], 0);
        assert_eq!(portal["deviceId"], "keep-me");
        // The same address again, and an older item typed without a scheme, are found rather than duplicated.
        assert!(matches!(add_bookmark(&mut portal, &url("https://example.com/docs"), None, None, "id-2".into(), String::new()).unwrap(), Added::Exists(ref item) if item["id"] == "id-1"));
        assert!(matches!(add_bookmark(&mut portal, &url("https://news.example.org/"), None, None, "id-3".into(), String::new()).unwrap(), Added::Exists(ref item) if item["id"] == "old"));
        assert_eq!(portal["items"].as_array().unwrap().len(), 2);
        // No choice, or a category the file no longer has, files the page under 「미분류」 — not the first category.
        let Added::Added(plain) = add_bookmark(&mut portal, &url("https://example.com/plain"), None, None, "id-4".into(), String::new()).unwrap() else { panic!() };
        assert_eq!(plain["category"], "");
        let Added::Added(gone) = add_bookmark(&mut portal, &url("https://example.com/gone"), None, Some("deleted"), "id-5".into(), String::new()).unwrap() else { panic!() };
        assert_eq!(gone["category"], "");
        let order: Vec<String> = categories_of(&portal).iter().map(|c| c["id"].as_str().unwrap().to_string()).collect();
        assert_eq!(order, ["a", "b", "z"]);
    }

    #[test]
    fn a_title_less_page_is_named_after_its_host_and_an_empty_file_gets_items() {
        let mut portal = json!({});
        let Added::Added(added) = add_bookmark(&mut portal, &url("https://www.example.com/a"), Some("\u{7}  "), None, "id".into(), String::new()).unwrap() else { panic!() };
        assert_eq!(added["name"], "example.com");
        assert_eq!(portal["items"][0]["category"], "");
        let long = "가".repeat(NAME_MAX + 50);
        let Added::Added(added) = add_bookmark(&mut portal, &url("https://example.com/b"), Some(&long), None, "id2".into(), String::new()).unwrap() else { panic!() };
        assert_eq!(added["name"].as_str().unwrap().chars().count(), NAME_MAX);
    }

    #[test]
    fn a_save_from_an_older_copy_keeps_what_it_never_saw_and_drops_what_it_removed() {
        let current = json!({ "items": [{ "id": "seen-kept" }, { "id": "seen-removed" }, { "id": "added-by-browser" }] });
        let mut data = json!({ "items": [{ "id": "seen-kept", "name": "edited" }, { "id": "new-in-view" }] });
        keep_unseen_items(&mut data, Some(&current), &["seen-kept".into(), "seen-removed".into(), "new-in-view".into()]);
        let ids: Vec<&str> = data["items"].as_array().unwrap().iter().map(|item| item["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["seen-kept", "new-in-view", "added-by-browser"]);
        assert_eq!(data["items"][0]["name"], "edited");
        // No file yet, or no item list: nothing to keep.
        keep_unseen_items(&mut data, None, &[]);
        assert_eq!(data["items"].as_array().unwrap().len(), 3);
    }

    #[test]
    fn the_panel_edits_or_removes_only_the_bookmark_of_the_page_on_screen() {
        let mut portal = json!({
            "items": [
                { "id": "page", "name": "Old", "type": "web", "url": "https://example.com/docs", "category": "" },
                { "id": "other", "name": "Other", "type": "web", "url": "https://other.example/", "category": "a" },
            ],
            "categories": [{ "id": "a", "name": "A", "order": 0 }],
        });
        let page = url("https://example.com/docs");
        // Rename and move; a name that cleans to nothing keeps the old one.
        assert_eq!(update_bookmark(&mut portal, "page", &page, Some("  New\tname "), Some("a")).unwrap(), json!({ "id": "page", "name": "New name", "category": "a" }));
        assert_eq!(update_bookmark(&mut portal, "page", &page, Some(" \u{7} "), Some("")).unwrap()["name"], "New name");
        assert_eq!(portal["items"][0]["category"], "");
        // An unknown category is refused and changes nothing.
        assert!(update_bookmark(&mut portal, "page", &page, Some("X"), Some("deleted")).is_err());
        assert_eq!(portal["items"][0]["name"], "New name");
        // Another bookmark, or this id with another address, is not the page on screen.
        assert!(update_bookmark(&mut portal, "other", &page, Some("X"), None).is_err());
        assert!(remove_bookmark(&mut portal, "page", &url("https://example.com/elsewhere")).is_err());
        assert_eq!(remove_bookmark(&mut portal, "page", &page).unwrap()["id"], "page");
        let ids: Vec<&str> = portal["items"].as_array().unwrap().iter().map(|item| item["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["other"]);
        assert!(remove_bookmark(&mut portal, "page", &page).is_err());
    }

    #[test]
    fn ids_are_version_4_uuids_and_times_match_to_iso_string() {
        let id = new_item_id().unwrap();
        assert_eq!(id.len(), 36);
        assert_eq!(&id[14..15], "4");
        assert!(matches!(&id[19..20], "8" | "9" | "a" | "b"));
        let time = now_iso();
        assert_eq!(time.len(), 24);
        assert!(time.ends_with('Z') && &time[10..11] == "T" && &time[19..20] == ".");
    }
}
