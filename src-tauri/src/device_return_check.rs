//! 반납 점검 (src/DeviceReturnCheckSection.tsx): how many AgentsToZ Browser site logins this Mac holds, per browser profile —
//! numbers only. The counts are read from keychain attributes (no owner sheet, no secret, no site name:
//! `AgentsToZBrowserKeychainSiteCount` and `AgentsToZBrowserKeychainProfileCounts` in native/browser-keychain/BrowserKeychain.m).
//! The page never gets the list; viewing saved logins stays the one authenticated command in src/browser_keychain.rs.
//! The main window only.
//!
//! Each browser profile has its keychain (owner decision 2026-12-12): a site login names the profiles that may use it. The
//! original answer (`profiles: [{key: "default", count}]`, every site login under one line) is kept as it was for the screen
//! that reads it; the per-profile counts are added beside it (2026-12-12 review):
//! - `byProfile`: `[{key, kind, count}]` — `kind` is `shared` (`*`, every profile), `default` (the original 「기본」 profile),
//!   `chrome-linked` or `added`; a login naming several profiles counts under each, so these do not add up to the total;
//! - `unassigned`: logins no profile uses (an empty list); `unrecorded`: logins whose profiles are only in the stored entry
//!   (saved before the 2026-12-12 mirror attribute) — not read here, since that would mean reading the secret;
//! - `otherKeys`: names that are not a browser profile key (counted, never shown).
//! Profile keys are random folder names (`hub-profile-<32hex>`) or Chrome's profile number — no site, account or value.

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::c_int;
    extern "C" {
        pub(super) fn AgentsToZBrowserKeychainSiteCount() -> c_int;
        pub(super) fn AgentsToZBrowserKeychainProfileCounts(out: *mut u8, capacity: c_int) -> c_int;
    }
}

const COUNT_CAP: u64 = 100_000;
const PROFILE_ROWS: usize = 256;

fn profile_kind(key: &str) -> Option<&'static str> {
    if key == "*" { return Some("shared"); }
    if !crate::workroom_browser::valid_personal_profile(key) { return None; }
    Some(if key == "agentstoz-browser-hub" { "default" } else if key.starts_with("chrome-linked-") { "chrome-linked" } else { "added" })
}

/// The per-profile fields, rebuilt from the bridge's JSON so that only keys that are browser profile keys and bounded numbers
/// reach the page. None when the payload is not that shape (the answer then keeps only the original fields).
fn profile_fields(raw: &[u8]) -> Option<serde_json::Map<String, serde_json::Value>> {
    use serde_json::{json, Value};
    let value: Value = serde_json::from_slice(raw).ok()?;
    let number = |field: &str| value.get(field).and_then(Value::as_u64).map(|n| n.min(COUNT_CAP));
    let keys = value.get("keys")?.as_object()?;
    let (unassigned, unrecorded, mut other) = (number("unassigned")?, number("unrecorded")?, number("otherKeys")?);
    let mut rows: Vec<(String, &'static str, u64)> = Vec::new();
    for (key, count) in keys {
        let count = count.as_u64()?.min(COUNT_CAP);
        match profile_kind(key) {
            Some(kind) if rows.len() < PROFILE_ROWS => rows.push((key.clone(), kind, count)),
            _ => other = (other + count).min(COUNT_CAP),
        }
    }
    let order = |kind: &str| match kind { "default" => 0, "shared" => 1, "added" => 2, _ => 3 };
    rows.sort_by(|a, b| order(a.1).cmp(&order(b.1)).then_with(|| a.0.cmp(&b.0)));
    let mut fields = serde_json::Map::new();
    fields.insert("byProfile".into(), Value::Array(rows.into_iter().map(|(key, kind, count)| json!({"key": key, "kind": kind, "count": count})).collect()));
    fields.insert("unassigned".into(), Value::from(unassigned));
    fields.insert("unrecorded".into(), Value::from(unrecorded));
    fields.insert("otherKeys".into(), Value::from(other));
    Some(fields)
}

/// The answer the screen reads (src/deviceReturnCheck.ts `BrowserProfileLoginCounts`): the original line, and the per-profile
/// counts when the bridge could read them.
pub(crate) fn counts_answer(count: i32, by_profile: Option<&[u8]>) -> Result<serde_json::Value, &'static str> {
    if count < 0 { return Err("unavailable"); }
    let mut answer = serde_json::json!({"profiles": [{"key": "default", "count": count}]});
    if let (Some(fields), Some(object)) = (by_profile.and_then(profile_fields), answer.as_object_mut()) { object.extend(fields); }
    Ok(answer)
}

#[cfg(target_os = "macos")]
fn read_counts() -> Result<serde_json::Value, &'static str> {
    let total = unsafe { mac::AgentsToZBrowserKeychainSiteCount() };
    let mut buffer = vec![0u8; 64 * 1024];
    let length = unsafe { mac::AgentsToZBrowserKeychainProfileCounts(buffer.as_mut_ptr(), buffer.len() as std::ffi::c_int) };
    let by_profile = usize::try_from(length).ok().filter(|n| *n <= buffer.len()).map(|n| &buffer[..n]);
    counts_answer(total, by_profile)
}

#[tauri::command]
pub(crate) async fn browser_profile_login_counts(window: tauri::WebviewWindow) -> Result<serde_json::Value, &'static str> {
    if window.label() != "main" { return Err("invalid"); }
    #[cfg(target_os = "macos")]
    return tauri::async_runtime::spawn_blocking(read_counts).await.map_err(|_| "unavailable")?;
    #[cfg(not(target_os = "macos"))]
    Err("unsupported")
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    #[test]
    fn the_answer_is_counts_only() {
        assert_eq!(super::counts_answer(-1, None), Err("unavailable"));
        assert_eq!(super::counts_answer(3, None).unwrap(), json!({"profiles": [{"key": "default", "count": 3}]}));
        // A payload that is not the bridge's shape leaves the original answer as it was.
        assert_eq!(super::counts_answer(3, Some(b"not json")).unwrap(), json!({"profiles": [{"key": "default", "count": 3}]}));
        assert_eq!(super::counts_answer(3, Some(br#"{"keys":{}}"#)).unwrap(), json!({"profiles": [{"key": "default", "count": 3}]}));
    }

    #[test]
    fn site_logins_are_counted_per_profile_key_beside_the_original_line() {
        let added = "hub-profile-0123456789abcdef0123456789abcdef";
        let payload = json!({"keys": {added: 2, "*": 1, "agentstoz-browser-hub": 4, "chrome-linked-3": 1, "@workroom": 2, "https://a.example": 1},
            "unassigned": 3, "unrecorded": 5, "otherKeys": 1}).to_string();
        let answer = super::counts_answer(9, Some(payload.as_bytes())).unwrap();
        // Backward compatible: the field the screen reads today is unchanged.
        assert_eq!(answer["profiles"], json!([{"key": "default", "count": 9}]));
        assert_eq!(answer["byProfile"], json!([
            {"key": "agentstoz-browser-hub", "kind": "default", "count": 4},
            {"key": "*", "kind": "shared", "count": 1},
            {"key": added, "kind": "added", "count": 2},
            {"key": "chrome-linked-3", "kind": "chrome-linked", "count": 1},
        ]));
        assert_eq!(answer["unassigned"], 3);
        assert_eq!(answer["unrecorded"], 5);
        // Names that are not profile keys (a Workroom scope, anything else) are counted, never passed on.
        assert_eq!(answer["otherKeys"], 4);
        let text = answer.to_string();
        assert!(!text.contains("@workroom") && !text.contains("example"), "{text}");
        assert_eq!(answer.as_object().unwrap().len(), 5);
    }

    #[test]
    fn counts_are_bounded() {
        let payload = json!({"keys": {"*": 10_000_000u64}, "unassigned": 10_000_000u64, "unrecorded": 0, "otherKeys": 0}).to_string();
        let answer = super::counts_answer(1, Some(payload.as_bytes())).unwrap();
        assert_eq!(answer["byProfile"][0]["count"], super::COUNT_CAP);
        assert_eq!(answer["unassigned"], super::COUNT_CAP);
    }
}
