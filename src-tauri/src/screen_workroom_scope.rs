//! Widening a Screen-registered device's Workroom scope (C7, owner decision 12): only the Mac's owner, on this app's screen,
//! with Touch ID or an Apple Watch — not the Mac password. This command asks macOS first, then hands the scope to the sidecar
//! signed with the per-process owner key (the one community seat writes use, src/community_seat_write.rs) under its own label,
//! so a seat proof never stands in for it. Narrowing (fewer projects or features, or off) is an ordinary management request
//! and never comes here.
//!
//! The proof is HMAC-SHA256 over `screen-scope-v1\n<issuedAt>\n<nonce>\n<argsJson>` — the same bytes the sidecar checks
//! (src/screenWorkroomScopeProof.ts). `issuedAt` is within a minute and each nonce is taken once.
use crate::community_seat_write::owner_key;
use hmac::{Hmac, Mac};
use sha2::Sha256;

pub(crate) const SCREEN_WORKROOM_SCOPE_PATH: &str = "/api/remote-control/screen-workroom/scope";
/// The sidecar's cap (SCREEN_WORKROOM_SCOPE_ARGS_MAX_BYTES): the args ride inside a 4 KiB management request.
const MAX_ARGS_BYTES: usize = 3_000;
const OWNER_SHEET_SECONDS: u32 = 120;

/// Exactly the five keys the sidecar parses, serialized in the dialog's order.
#[derive(serde::Deserialize, serde::Serialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct ScopeArgs {
    session_id: String,
    expected_revision: Option<u64>,
    enabled: bool,
    target_ids: Vec<String>,
    workspace_scopes: Vec<String>,
}

fn hex(bytes: &[u8]) -> String { bytes.iter().map(|b| format!("{:02x}", b)).collect() }

/// Checked before Touch ID is asked for, so a malformed or narrowing request never shows the owner a sheet. The sidecar
/// checks everything again (unknown features, registered projects, the stored revision).
pub(crate) fn validate(args: &ScopeArgs) -> Result<String, String> {
    let uuid = args.session_id.len() == 36
        && args.session_id.chars().enumerate().all(|(i, c)| if [8, 13, 18, 23].contains(&i) { c == '-' } else { c.is_ascii_hexdigit() });
    if !uuid { return Err("연결을 다시 확인하세요.".into()); }
    if !args.enabled { return Err("범위를 끄는 저장에는 Touch ID가 필요하지 않습니다.".into()); }
    if args.target_ids.is_empty() || args.target_ids.len() > 256 || args.workspace_scopes.len() > 32 {
        return Err("허용할 프로젝트와 기능을 확인하세요.".into());
    }
    let json = serde_json::to_string(args).map_err(|_| "허용할 프로젝트와 기능을 확인하세요.".to_string())?;
    if json.len() > MAX_ARGS_BYTES { return Err("등록 프로젝트가 많아 한 번에 허용할 수 없습니다. 프로젝트를 하나 고르세요.".into()); }
    Ok(json)
}

pub(crate) fn proof_message(issued_at: u64, nonce: &str, args_json: &str) -> String {
    format!("screen-scope-v1\n{}\n{}\n{}", issued_at, nonce, args_json)
}
pub(crate) fn proof(key: &[u8], issued_at: u64, nonce: &str, args_json: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC takes any key length");
    mac.update(proof_message(issued_at, nonce, args_json).as_bytes());
    hex(&mac.finalize().into_bytes())
}

fn reason(args: &ScopeArgs) -> String {
    format!("화면 등록 기기의 워크룸 범위를 넓힙니다 (프로젝트 {}개 · 기능 {}개).", args.target_ids.len(), args.workspace_scopes.len())
}

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{c_char, CString};
    extern "C" { fn agentstoz_owner_authenticate_biometric(reason: *const c_char, timeout_seconds: u32) -> i32; }
    pub(super) fn authenticate(reason: &str) -> Result<(), String> {
        let text = CString::new(reason).map_err(|_| "확인 문구를 만들지 못했습니다.".to_string())?;
        match unsafe { agentstoz_owner_authenticate_biometric(text.as_ptr(), super::OWNER_SHEET_SECONDS) } {
            0 => Ok(()),
            1 => Err("Touch ID 확인을 취소해 범위를 넓히지 않았습니다.".into()),
            2 => Err("이 Mac에서 Touch ID나 Apple Watch 확인을 쓸 수 없어 범위를 넓히지 않았습니다.".into()),
            4 => Err("Touch ID 확인 시간이 지나 범위를 넓히지 않았습니다.".into()),
            _ => Err("소유자 확인에 실패해 범위를 넓히지 않았습니다.".into()),
        }
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}
fn nonce() -> String { let mut b = [0u8; 16]; getrandom::fill(&mut b).expect("secure randomness"); hex(&b) }

/// One owner confirmation, then the signed scope. Answers the sidecar's `{status, body}` as the management proxy does.
#[tauri::command]
pub(crate) async fn screen_workroom_scope_write(args: ScopeArgs, window: tauri::WebviewWindow, state: tauri::State<'_, crate::AppState>) -> Result<serde_json::Value, String> {
    let args_json = validate(&args)?;
    // The owner sheet follows the active app: bring the asking window forward first (as the seat writes do).
    let _ = window.unminimize();
    let _ = window.set_focus();
    let capability = state.remote_control_capability.lock().unwrap_or_else(|e| e.into_inner()).clone()
        .ok_or_else(|| "원격 제어 보안 연결을 준비하지 못했습니다.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || -> Result<serde_json::Value, String> {
        #[cfg(target_os = "macos")]
        mac::authenticate(&reason(&args))?;
        #[cfg(not(target_os = "macos"))]
        { let _ = (reason(&args), &args_json, &capability); return Err("화면 등록 기기의 워크룸 범위는 Mac의 AgentsToZ 앱에서 Touch ID로만 넓힐 수 있습니다.".into()); }
        #[allow(unreachable_code)]
        {
            let issued_at = now_ms();
            let nonce = nonce();
            let body = serde_json::json!({"argsJson": args_json, "issuedAt": issued_at, "nonce": nonce,
                "proof": proof(owner_key(), issued_at, &nonce, &args_json)});
            crate::authenticated_remote_control_management_request_with_limits(&capability, SCREEN_WORKROOM_SCOPE_PATH, "POST", body,
                crate::REMOTE_CONTROL_MANAGEMENT_REQUEST_MAX_BYTES, std::time::Duration::from_secs(20))
        }
    }).await.map_err(|e| format!("범위 저장 작업을 완료하지 못했습니다: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;
    const SESSION: &str = "6f1c2b8e-3a4d-4e5f-9a6b-7c8d9e0f1a2b";
    fn args(enabled: bool, targets: Vec<&str>, features: Vec<&str>) -> ScopeArgs {
        ScopeArgs { session_id: SESSION.into(), expected_revision: None, enabled,
            target_ids: targets.into_iter().map(String::from).collect(), workspace_scopes: features.into_iter().map(String::from).collect() }
    }

    #[test]
    fn proof_matches_the_shared_vector() {
        // The same vector is checked by the sidecar (tests/screen-workroom-scope-proof.test.ts).
        let key = [7u8; 32];
        let json = validate(&args(true, vec!["project-a"], vec!["tester.read"])).unwrap();
        assert_eq!(json, format!("{{\"sessionId\":\"{}\",\"expectedRevision\":null,\"enabled\":true,\"targetIds\":[\"project-a\"],\"workspaceScopes\":[\"tester.read\"]}}", SESSION));
        assert_eq!(proof_message(1_700_000_000_000, "00ff00ff00ff00ff00ff00ff00ff00ff", &json),
            format!("screen-scope-v1\n1700000000000\n00ff00ff00ff00ff00ff00ff00ff00ff\n{}", json));
        assert_eq!(proof(&key, 1_700_000_000_000, "00ff00ff00ff00ff00ff00ff00ff00ff", &json),
            include_str!("../../tests/fixtures/screen-workroom-scope-proof.txt").trim());
        // Never the seat label: a seat proof of the same bytes differs.
        assert_ne!(proof(&key, 1_700_000_000_000, "00ff00ff00ff00ff00ff00ff00ff00ff", &json),
            crate::community_seat_write::proof(&key, "seat-alias", 1_700_000_000_000, "00ff00ff00ff00ff00ff00ff00ff00ff", &json));
    }

    #[test]
    fn a_request_is_checked_before_any_sheet() {
        assert!(validate(&args(false, vec![], vec![])).is_err());
        assert!(validate(&args(true, vec![], vec!["tester.read"])).is_err());
        assert!(validate(&ScopeArgs { session_id: "not-a-session".into(), ..args(true, vec!["a"], vec![]) }).is_err());
        assert!(validate(&ScopeArgs { session_id: SESSION.replace('-', "x"), ..args(true, vec!["a"], vec![]) }).is_err());
        let many: Vec<String> = (0..120).map(|i| format!("project-{}-{}", "x".repeat(24), i)).collect();
        assert!(validate(&ScopeArgs { target_ids: many, ..args(true, vec![], vec![]) }).is_err());
        assert!(serde_json::from_str::<ScopeArgs>(&format!("{{\"sessionId\":\"{}\",\"expectedRevision\":null,\"enabled\":true,\"targetIds\":[\"a\"],\"workspaceScopes\":[],\"historyScopes\":[]}}", SESSION)).is_err());
        assert_eq!(reason(&args(true, vec!["a", "b"], vec!["tester.read"])), "화면 등록 기기의 워크룸 범위를 넓힙니다 (프로젝트 2개 · 기능 1개).");
    }

    #[test]
    fn the_signed_route_is_in_the_management_allowlist() {
        assert!(crate::is_allowed_remote_control_management_route("POST", SCREEN_WORKROOM_SCOPE_PATH));
    }
}
