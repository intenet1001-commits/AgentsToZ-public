//! 인증키 백업 파일 (src/deviceKeyBackupHost.ts, docs/claude/project-lifecycle.md 「인증키 백업 파일」): the main window only,
//! the route's own limits, and the device-backup bridge's three outcomes. Export and import first ask macOS for the owner
//! (Touch ID, Watch or the Mac password) and then sign the exact arguments with the per-process owner key the seat writes use
//! (src/community_seat_write.rs) under their own label — `key-backup-v1\n<op>\n<issuedAt>\n<nonce>\n<argsJson>`, the bytes
//! src/deviceKeyBackupProof.ts checks. `status`, `inspect`, `import-status` and `imports` read only and ask for nobody;
//! `export-saved` only records an export the owner already confirmed (its single-use `exportId`).
//! The arguments carry the passphrase and the file: they live in this process's memory only for the request, never in a log.
use crate::community_seat_write::owner_key;
use hmac::{Hmac, Mac};
use sha2::Sha256;

pub(crate) const DEVICE_KEY_BACKUP_PATH: &str = "/api/device-key-backup";
/// The sidecar's body limit for the route (3 MiB of signed arguments + 64 KiB).
pub(crate) const DEVICE_KEY_BACKUP_REQUEST_MAX_BYTES: usize = 3 * 1024 * 1024 + 64 * 1024;
/// `export` answers with the file (at most 1 MiB) as a JSON string.
pub(crate) const DEVICE_KEY_BACKUP_RESPONSE_MAX_BYTES: usize = 4 * 1024 * 1024;
const OWNER_OPERATIONS: [&str; 2] = ["export", "import"];
/// `export-saved` records that an answered export was written to disk: it takes the single-use `exportId` the owner-confirmed
/// export answered (src/deviceKeyBackupHost.ts), so it asks for nobody again.
const READ_OPERATIONS: [&str; 5] = ["status", "export-saved", "inspect", "import-status", "imports"];
const OWNER_SHEET_SECONDS: u32 = 120;

fn hex(bytes: &[u8]) -> String { bytes.iter().map(|b| format!("{:02x}", b)).collect() }

pub(crate) fn proof_message(operation: &str, issued_at: u64, nonce: &str, args_json: &str) -> String {
    format!("key-backup-v1\n{}\n{}\n{}\n{}", operation, issued_at, nonce, args_json)
}
pub(crate) fn proof(key: &[u8], operation: &str, issued_at: u64, nonce: &str, args_json: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC takes any key length");
    mac.update(proof_message(operation, issued_at, nonce, args_json).as_bytes());
    hex(&mac.finalize().into_bytes())
}

/// Checked before any owner sheet: an unknown operation or an oversized request never shows the owner the sheet.
pub(crate) fn validate(op: &str, args: &serde_json::Value) -> Result<String, String> {
    if !OWNER_OPERATIONS.contains(&op) && !READ_OPERATIONS.contains(&op) { return Err("지원하지 않는 인증키 백업 요청입니다.".into()); }
    if !args.is_object() { return Err("인증키 백업 요청을 확인하세요.".into()); }
    let json = serde_json::to_string(args).map_err(|_| "인증키 백업 요청을 확인하세요.".to_string())?;
    if json.len() > 3 * 1024 * 1024 { return Err("인증키 백업 파일이 너무 큽니다.".into()); }
    Ok(json)
}

fn reason(op: &str) -> &'static str {
    if op == "export" { "이 기기의 API 키와 GitHub 토큰을 암호 걸린 인증키 백업 파일로 내보냅니다." }
    else { "인증키 백업 파일의 키를 이 기기에 저장합니다." }
}

/// The bridge's two failures in this route's words: «보내지 못했습니다» may be pressed again; «결과를 확인하지 못했습니다» may not.
pub(crate) fn failure_message(failure: crate::ManagementRequestFailure) -> String {
    match failure {
        crate::ManagementRequestFailure::NotSent(detail) => format!("인증키 백업 요청을 보내지 못했습니다 — {}", detail),
        crate::ManagementRequestFailure::Unknown(_) => "인증키 백업 요청의 결과를 확인하지 못했습니다 — 다시 보내지 말고 「결과 다시 읽기」로 확인하세요.".into(),
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{c_char, CString};
    extern "C" { fn agentstoz_owner_authenticate(reason: *const c_char, timeout_seconds: u32) -> i32; }
    pub(super) fn authenticate(reason: &str) -> Result<(), String> {
        let text = CString::new(reason).map_err(|_| "확인 문구를 만들지 못했습니다.".to_string())?;
        match unsafe { agentstoz_owner_authenticate(text.as_ptr(), super::OWNER_SHEET_SECONDS) } {
            0 => Ok(()),
            1 => Err("소유자 확인(Touch ID·Mac 암호)을 취소해 실행하지 않았습니다.".into()),
            2 => Err("이 Mac에서 소유자 확인(Touch ID·암호)을 쓸 수 없어 실행하지 않았습니다.".into()),
            4 => Err("소유자 확인(Touch ID·Mac 암호) 시간이 지나 실행하지 않았습니다.".into()),
            _ => Err("소유자 확인에 실패해 실행하지 않았습니다.".into()),
        }
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}
fn nonce() -> String { let mut b = [0u8; 16]; getrandom::fill(&mut b).expect("secure randomness"); hex(&b) }

#[tauri::command]
pub(crate) async fn device_key_backup_request(op: String, args: serde_json::Value, window: tauri::WebviewWindow,
    state: tauri::State<'_, crate::AppState>) -> Result<serde_json::Value, String> {
    let args_json = validate(&op, &args).map_err(|e| failure_message(crate::ManagementRequestFailure::NotSent(e)))?;
    drop(args);
    if window.label() != "main" {
        return Err(failure_message(crate::ManagementRequestFailure::NotSent("앱의 메인 창에서만 실행할 수 있습니다.".into())));
    }
    let body = if OWNER_OPERATIONS.contains(&op.as_str()) {
        // The owner sheet follows the active app: bring the asking window forward first (as the seat writes do).
        let _ = window.unminimize();
        let _ = window.set_focus();
        let operation = op.clone();
        tauri::async_runtime::spawn_blocking(move || -> Result<serde_json::Value, String> {
            #[cfg(target_os = "macos")]
            mac::authenticate(reason(&operation))?;
            #[cfg(not(target_os = "macos"))]
            { let _ = (reason(&operation), &args_json); return Err("인증키 백업 파일은 지금은 Mac의 AgentsToZ 앱에서만, Touch ID나 Mac 암호로 확인한 뒤 만들고 가져올 수 있습니다 — Windows Hello 확인은 아직 없습니다.".into()); }
            #[allow(unreachable_code)]
            {
                let issued_at = now_ms();
                let nonce = nonce();
                let proof = proof(owner_key(), &operation, issued_at, &nonce, &args_json);
                Ok(serde_json::json!({"op": operation, "argsJson": args_json, "issuedAt": issued_at, "nonce": nonce, "proof": proof}))
            }
        }).await.map_err(|e| format!("소유자 확인을 완료하지 못했습니다: {}", e))
            // Nothing reached the route before this point: a cancelled sheet or a failed join may be pressed again.
            .and_then(|signed| signed)
            .map_err(|e| failure_message(crate::ManagementRequestFailure::NotSent(e)))?
    } else {
        serde_json::json!({"op": op, "argsJson": args_json})
    };
    crate::device_management_request(window, state, DEVICE_KEY_BACKUP_PATH, body, DEVICE_KEY_BACKUP_REQUEST_MAX_BYTES, failure_message).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proof_matches_the_shared_vector() {
        // The same vector is checked by the sidecar (tests/device-key-backup.test.ts).
        let key = [7u8; 32];
        let json = validate("export", &serde_json::json!({"passphrase": "correct horse battery"})).unwrap();
        assert_eq!(json, "{\"passphrase\":\"correct horse battery\"}");
        assert_eq!(proof_message("export", 1_700_000_000_000, "00ff00ff00ff00ff00ff00ff00ff00ff", &json),
            format!("key-backup-v1\nexport\n1700000000000\n00ff00ff00ff00ff00ff00ff00ff00ff\n{}", json));
        assert_eq!(proof(&key, "export", 1_700_000_000_000, "00ff00ff00ff00ff00ff00ff00ff00ff", &json),
            include_str!("../../tests/fixtures/device-key-backup-proof.txt").trim());
        // Never a seat proof of the same bytes.
        assert_ne!(proof(&key, "export", 1_700_000_000_000, "00ff00ff00ff00ff00ff00ff00ff00ff", &json),
            crate::community_seat_write::proof(&key, "export", 1_700_000_000_000, "00ff00ff00ff00ff00ff00ff00ff00ff", &json));
    }

    #[test]
    fn a_request_is_checked_before_any_sheet() {
        assert!(validate("delete", &serde_json::json!({})).is_err());
        assert!(validate("export", &serde_json::json!("x")).is_err());
        assert!(validate("import", &serde_json::json!({"fileText": "a".repeat(3 * 1024 * 1024)})).is_err());
        assert!(validate("status", &serde_json::json!({})).is_ok());
        assert!(validate("export-saved", &serde_json::json!({"exportId": "00000000-0000-4000-8000-000000000000"})).is_ok());
        assert_eq!(reason("import"), "인증키 백업 파일의 키를 이 기기에 저장합니다.");
    }

    #[test]
    fn the_route_has_its_own_command_and_limits() {
        assert!(crate::is_allowed_remote_control_management_route("POST", DEVICE_KEY_BACKUP_PATH));
        assert!(!crate::is_allowed_remote_control_management_route("GET", DEVICE_KEY_BACKUP_PATH));
        assert_eq!(crate::remote_control_management_response_max_bytes(DEVICE_KEY_BACKUP_PATH), DEVICE_KEY_BACKUP_RESPONSE_MAX_BYTES);
        // The generic management command cannot reach it (only device_key_backup_request does).
        assert_eq!(crate::authenticated_remote_control_management_request("capability", DEVICE_KEY_BACKUP_PATH, "POST", serde_json::json!({"op": "status"})),
            Err("허용되지 않은 원격 제어 관리 요청입니다.".to_string()));
        assert!(failure_message(crate::ManagementRequestFailure::Unknown("x".into())).contains("다시 보내지 말고"));
        assert!(failure_message(crate::ManagementRequestFailure::NotSent("연결 실패".into())).contains("보내지 못했습니다"));
    }
}
