//! Community seats (「호」) and the 선임 candidate order are changed only by the Mac's owner, on this app's screen
//! (PLAN 4-3, 2026-11-29). This command asks macOS for the owner's confirmation (Touch ID, Watch or the Mac password) once
//! for a batch of writes, then hands each write to the sidecar signed with a key that exists only in this process and the
//! sidecar it started. The sidecar accepts a seat write with nothing else: not from the browser, an AI tool or MCP.
//!
//! The proof is HMAC-SHA256 over `seat-v1\n<operation>\n<issuedAt>\n<nonce>\n<argsJson>` — the same bytes the sidecar
//! checks (src/communitySeatProof.ts). `issuedAt` is within a minute and each nonce is taken once.
use hmac::{Hmac, Mac};
use sha2::Sha256;
use std::sync::OnceLock;

pub(crate) const SEAT_WRITE_OPERATIONS: [&str; 7] =
    ["seat-create", "seat-assign", "seat-vacate", "seat-remove", "seat-alias", "senior-candidates", "hall-schedule-save"];
const MAX_WRITES: usize = 16;
const MAX_ARGS_BYTES: usize = 4096;
/// How long the owner sheet may wait; the seat screen counts down the same 120 s (src/CommunitySeatsPane.tsx).
pub(crate) const OWNER_SHEET_SECONDS: u32 = 120;

static OWNER_KEY: OnceLock<[u8; 32]> = OnceLock::new();
/// Also signs a widening of a Screen-registered device's Workroom scope (src/screen_workroom_scope.rs, its own label).
pub(crate) fn owner_key() -> &'static [u8; 32] {
    OWNER_KEY.get_or_init(|| {
        let mut key = [0u8; 32];
        getrandom::fill(&mut key).expect("secure randomness for the seat owner key");
        key
    })
}
/// For the sidecar at launch, through the inherited descriptor (the environment on Windows); read there once.
pub(crate) fn owner_key_hex() -> String { hex(owner_key()) }
fn hex(bytes: &[u8]) -> String { bytes.iter().map(|b| format!("{:02x}", b)).collect() }

pub(crate) fn proof_message(operation: &str, issued_at: u64, nonce: &str, args_json: &str) -> String {
    format!("seat-v1\n{}\n{}\n{}\n{}", operation, issued_at, nonce, args_json)
}
pub(crate) fn proof(key: &[u8], operation: &str, issued_at: u64, nonce: &str, args_json: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC takes any key length");
    mac.update(proof_message(operation, issued_at, nonce, args_json).as_bytes());
    hex(&mac.finalize().into_bytes())
}

#[derive(serde::Deserialize, Clone)]
pub(crate) struct SeatWrite { operation: String, #[serde(default)] args: serde_json::Value }

/// Checked before the owner is asked (Touch ID, Watch or the Mac password), so a malformed batch never shows the owner a sheet.
pub(crate) fn validate(writes: &[SeatWrite]) -> Result<Vec<(String, String)>, String> {
    if writes.is_empty() || writes.len() > MAX_WRITES { return Err("자리 변경을 확인하세요.".into()); }
    writes.iter().map(|w| {
        if !SEAT_WRITE_OPERATIONS.contains(&w.operation.as_str()) { return Err("지원하지 않는 자리 변경입니다.".to_string()); }
        if !w.args.is_object() { return Err("자리 변경 내용을 확인하세요.".to_string()); }
        let json = serde_json::to_string(&w.args).map_err(|_| "자리 변경 내용을 확인하세요.".to_string())?;
        if json.len() > MAX_ARGS_BYTES { return Err("자리 변경 내용이 너무 큽니다.".to_string()); }
        Ok((w.operation.clone(), json))
    }).collect()
}

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{c_char, CString};
    extern "C" { fn agentstoz_owner_authenticate(reason: *const c_char, timeout_seconds: u32) -> i32; }
    pub(super) fn authenticate(reason: &str) -> Result<(), String> {
        let text = CString::new(reason).map_err(|_| "확인 문구를 만들지 못했습니다.".to_string())?;
        match unsafe { agentstoz_owner_authenticate(text.as_ptr(), super::OWNER_SHEET_SECONDS) } {
            0 => Ok(()),
            1 => Err("소유자 확인(Touch ID·Mac 암호)을 취소해 자리를 바꾸지 않았습니다.".into()),
            2 => Err("이 Mac에서 소유자 확인(Touch ID·암호)을 쓸 수 없어 자리를 바꾸지 않았습니다.".into()),
            4 => Err("소유자 확인(Touch ID·Mac 암호) 시간이 지나 자리를 바꾸지 않았습니다.".into()),
            _ => Err("소유자 확인에 실패해 자리를 바꾸지 않았습니다.".into()),
        }
    }
}

fn reason(writes: &[(String, String)]) -> String {
    if writes.len() > 1 { return format!("커뮤니티 자리 {}건을 바꿉니다.", writes.len()); }
    match writes[0].0.as_str() {
        "seat-create" => "커뮤니티에 자리(호)를 만듭니다.",
        "seat-assign" => "커뮤니티 자리(호)에 다른 기기를 앉힙니다.",
        "seat-vacate" => "커뮤니티 자리(호)를 비웁니다.",
        "seat-remove" => "빈 커뮤니티 자리(호)를 없앱니다.",
        "seat-alias" => "커뮤니티 자리(호)의 별칭을 바꿉니다.",
        "hall-schedule-save" => "전체방 정기 업무보고 시각을 바꿉니다.",
        _ => "전체방 선임 후보 순서를 바꿉니다.",
    }.to_string()
}
fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}
fn nonce() -> String { let mut b = [0u8; 16]; getrandom::fill(&mut b).expect("secure randomness"); hex(&b) }

/// One owner confirmation, then each write in order. Stops at the first refusal: the writes before it stay made, and the
/// answer says which one stopped (`done`), so the screen shows the seats as they now are.
#[tauri::command]
pub(crate) async fn community_seat_write(writes: Vec<SeatWrite>, window: tauri::WebviewWindow, state: tauri::State<'_, crate::AppState>) -> Result<serde_json::Value, String> {
    let checked = validate(&writes)?;
    // The owner sheet follows the active app: bring the asking window forward first, or the sheet can open behind other
    // windows and be approved after the wait ran out (2026-11-29). Best effort — a failed focus still asks.
    let _ = window.unminimize();
    let _ = window.set_focus();
    let capability = state.remote_control_capability.lock().unwrap_or_else(|e| e.into_inner()).clone()
        .ok_or_else(|| "자리 변경 보안 연결을 준비하지 못했습니다.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || -> Result<serde_json::Value, String> {
        #[cfg(target_os = "macos")]
        mac::authenticate(&reason(&checked))?;
        #[cfg(not(target_os = "macos"))]
        { let _ = reason(&checked); return Err("자리는 Mac의 AgentsToZ 앱에서 Touch ID나 Mac 암호로 확인해야만 바꿀 수 있습니다.".into()); }
        #[allow(unreachable_code)]
        {
            let mut last = serde_json::Value::Null;
            for (done, (operation, args_json)) in checked.iter().enumerate() {
                let issued_at = now_ms(); let nonce = nonce();
                let body = serde_json::json!({"operation":"seat-write","seatOperation":operation,"argsJson":args_json,
                    "issuedAt":issued_at,"nonce":nonce,"proof":proof(owner_key(),operation,issued_at,&nonce,args_json)});
                let reply = crate::authenticated_remote_control_management_request_with_limits(&capability, crate::AGENT_DIALOGUE_CONTROL_PATH,
                    "POST", body, 16_384, std::time::Duration::from_secs(20))?;
                let ok = reply.get("status").and_then(|s| s.as_u64()).map_or(false, |s| (200..300).contains(&s))
                    && reply.pointer("/body/success").and_then(|v| v.as_bool()) == Some(true);
                if !ok {
                    let message = reply.pointer("/body/error").and_then(|v| v.as_str()).unwrap_or("자리를 바꾸지 못했습니다.").to_string();
                    let code = reply.pointer("/body/code").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    return Ok(serde_json::json!({"done":done,"failed":{"code":code,"error":message},"seats":last}));
                }
                last = reply.pointer("/body/seats").cloned().unwrap_or(serde_json::Value::Null);
            }
            Ok(serde_json::json!({"done":checked.len(),"seats":last}))
        }
    }).await.map_err(|e| format!("자리 변경 작업을 완료하지 못했습니다: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn proof_matches_the_shared_vector() {
        // The same vector is checked by the sidecar (tests/community-seat-proof.test.ts).
        let key = [7u8; 32];
        assert_eq!(proof_message("seat-alias", 1_700_000_000_000, "00ff", "{\"alias\":\"회사\"}"),
            "seat-v1\nseat-alias\n1700000000000\n00ff\n{\"alias\":\"회사\"}");
        assert_eq!(proof(&key, "seat-alias", 1_700_000_000_000, "00ff", "{\"alias\":\"회사\"}"),
            include_str!("../../tests/fixtures/community-seat-proof.txt").trim());
    }

    #[test]
    fn hall_schedule_saves_use_the_mac_owner_confirmation_and_shared_proof() {
        let operation = "hall-schedule-save";
        let args_json = "{\"expectedRevision\":null,\"reportMinutes\":[387,725],\"timeZone\":\"Asia/Seoul\"}";
        let writes = validate(&[SeatWrite {
            operation: operation.into(),
            args: serde_json::from_str(args_json).unwrap(),
        }]).unwrap();
        assert_eq!(writes[0].1, args_json);
        assert_eq!(reason(&writes), "전체방 정기 업무보고 시각을 바꿉니다.");
        assert_eq!(proof(&[7u8; 32], operation, 1_700_000_000_000,
            "abababababababababababababababab", args_json), "dd227c7ebf5b06837603cf1565cf7ec004b50f9bc747fcbd286e90559316d729");
    }
    #[test]
    fn a_batch_is_checked_before_any_sheet() {
        let w = |op: &str, args: serde_json::Value| SeatWrite { operation: op.into(), args };
        assert!(validate(&[]).is_err());
        assert!(validate(&[w("lease-renew", serde_json::json!({}))]).is_err());
        assert!(validate(&[w("read", serde_json::json!({}))]).is_err());
        assert!(validate(&[w("seat-alias", serde_json::json!("x"))]).is_err());
        assert!(validate(&vec![w("seat-vacate", serde_json::json!({})); 17]).is_err());
        assert!(validate(&[w("seat-alias", serde_json::json!({"alias":"가".repeat(2000)}))]).is_err());
        assert_eq!(validate(&[w("seat-create", serde_json::json!({"number":3}))]).unwrap()[0].1, "{\"number\":3}");
        assert_eq!(reason(&[("seat-create".into(), "{}".into()), ("seat-create".into(), "{}".into())]), "커뮤니티 자리 2건을 바꿉니다.");
    }
}
