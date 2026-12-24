//! Registering a phone as this Mac's cross-device approver (docs/plans/cross-device-mobile-approval-2026-12-11.md, 2026-12-11):
//! only the Mac's owner, on this app's screen, with Touch ID or an Apple Watch. This command asks macOS first, then hands the
//! phone's identity to the sidecar signed with the per-process owner key under its own label (`cross-device-approver-v1`),
//! so neither a seat proof nor a Screen scope proof stands in for it. Removing an approver is narrowing and is an ordinary
//! management request that never comes here.
//!
//! The proof is HMAC-SHA256 over `cross-device-approver-v1\n<issuedAt>\n<nonce>\n<argsJson>` — the same bytes the sidecar
//! checks (src/crossDeviceApproverRegistry.ts). The sidecar also re-reads the issuer-signed directory: the phone must still be
//! there with the same device, enrollment and key, so this command cannot introduce a key of its own.
use crate::community_seat_write::owner_key;
use hmac::{Hmac, Mac};
use sha2::Sha256;

pub(crate) const CROSS_DEVICE_APPROVER_ADD_PATH: &str = "/api/remote-control/cross-device-approvers/add";
const OWNER_SHEET_SECONDS: u32 = 120;

/// Exactly the four keys the sidecar parses, serialized in its order.
#[derive(serde::Deserialize, serde::Serialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct ApproverArgs {
    device_id: String,
    enrollment_id: String,
    fingerprint: String,
    expected_revision: u64,
}

fn hex(bytes: &[u8]) -> String { bytes.iter().map(|b| format!("{:02x}", b)).collect() }
fn uuid(value: &str) -> bool {
    value.len() == 36 && value.chars().enumerate().all(|(i, c)| if [8, 13, 18, 23].contains(&i) { c == '-' } else { c.is_ascii_hexdigit() && !c.is_ascii_uppercase() })
}

/// Checked before Touch ID is asked for. The sidecar checks everything again (directory, key, revision).
pub(crate) fn validate(args: &ApproverArgs) -> Result<String, String> {
    if !uuid(&args.device_id) || !uuid(&args.enrollment_id) { return Err("등록할 휴대폰을 다시 고르세요.".into()); }
    if args.fingerprint.len() != 64 || !args.fingerprint.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()) {
        return Err("등록할 휴대폰을 다시 고르세요.".into());
    }
    if args.expected_revision > 9_007_199_254_740_991 { return Err("목록을 새로 고친 뒤 다시 등록하세요.".into()); }
    serde_json::to_string(args).map_err(|_| "등록할 휴대폰을 다시 고르세요.".to_string())
}

pub(crate) fn proof_message(issued_at: u64, nonce: &str, args_json: &str) -> String {
    format!("cross-device-approver-v1\n{}\n{}\n{}", issued_at, nonce, args_json)
}
pub(crate) fn proof(key: &[u8], issued_at: u64, nonce: &str, args_json: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC takes any key length");
    mac.update(proof_message(issued_at, nonce, args_json).as_bytes());
    hex(&mac.finalize().into_bytes())
}

/// The code the phone's 결재함 shows for its own key (crossDeviceApproverCode in the sidecar).
pub(crate) fn code(fingerprint: &str) -> String {
    format!("{}-{}", &fingerprint[0..4], &fingerprint[4..8]).to_uppercase()
}
fn reason(args: &ApproverArgs) -> String {
    format!("휴대폰({})이 이 Mac의 작업 시작을 결재하도록 등록합니다.", code(&args.fingerprint))
}

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{c_char, CString};
    extern "C" { fn agentstoz_owner_authenticate_biometric(reason: *const c_char, timeout_seconds: u32) -> i32; }
    pub(super) fn authenticate(reason: &str) -> Result<(), String> {
        let text = CString::new(reason).map_err(|_| "확인 문구를 만들지 못했습니다.".to_string())?;
        match unsafe { agentstoz_owner_authenticate_biometric(text.as_ptr(), super::OWNER_SHEET_SECONDS) } {
            0 => Ok(()),
            1 => Err("Touch ID 확인을 취소해 등록하지 않았습니다.".into()),
            2 => Err("이 Mac에서 Touch ID나 Apple Watch 확인을 쓸 수 없어 등록하지 않았습니다.".into()),
            4 => Err("Touch ID 확인 시간이 지나 등록하지 않았습니다.".into()),
            _ => Err("소유자 확인에 실패해 등록하지 않았습니다.".into()),
        }
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}
fn nonce() -> String { let mut b = [0u8; 16]; getrandom::fill(&mut b).expect("secure randomness"); hex(&b) }

/// One owner confirmation, then the signed registration. Answers the sidecar's `{status, body}` as the management proxy does.
#[tauri::command]
pub(crate) async fn cross_device_approver_add(args: ApproverArgs, window: tauri::WebviewWindow, state: tauri::State<'_, crate::AppState>) -> Result<serde_json::Value, String> {
    let args_json = validate(&args)?;
    let _ = window.unminimize();
    let _ = window.set_focus();
    let capability = state.remote_control_capability.lock().unwrap_or_else(|e| e.into_inner()).clone()
        .ok_or_else(|| "원격 제어 보안 연결을 준비하지 못했습니다.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || -> Result<serde_json::Value, String> {
        #[cfg(target_os = "macos")]
        mac::authenticate(&reason(&args))?;
        #[cfg(not(target_os = "macos"))]
        { let _ = (reason(&args), &args_json, &capability); return Err("결재할 휴대폰은 Mac의 AgentsToZ 앱에서 Touch ID로만 등록할 수 있습니다.".into()); }
        #[allow(unreachable_code)]
        {
            let issued_at = now_ms();
            let nonce = nonce();
            let body = serde_json::json!({"argsJson": args_json, "issuedAt": issued_at, "nonce": nonce,
                "proof": proof(owner_key(), issued_at, &nonce, &args_json)});
            crate::authenticated_remote_control_management_request_with_limits(&capability, CROSS_DEVICE_APPROVER_ADD_PATH, "POST", body,
                crate::REMOTE_CONTROL_MANAGEMENT_REQUEST_MAX_BYTES, std::time::Duration::from_secs(20))
        }
    }).await.map_err(|e| format!("등록 작업을 완료하지 못했습니다: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;
    const DEVICE: &str = "6f1c2b8e-3a4d-4e5f-9a6b-7c8d9e0f1a2b";
    const ENROLLMENT: &str = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
    fn args() -> ApproverArgs {
        ApproverArgs { device_id: DEVICE.into(), enrollment_id: ENROLLMENT.into(), fingerprint: "ab".repeat(32), expected_revision: 3 }
    }

    #[test]
    fn proof_matches_the_shared_vector() {
        // The same vector is checked by the sidecar (tests/cross-device-approver-registry.test.ts).
        let key = [7u8; 32];
        let json = validate(&args()).unwrap();
        assert_eq!(json, format!("{{\"deviceId\":\"{}\",\"enrollmentId\":\"{}\",\"fingerprint\":\"{}\",\"expectedRevision\":3}}", DEVICE, ENROLLMENT, "ab".repeat(32)));
        assert_eq!(proof(&key, 1_700_000_000_000, "00ff00ff00ff00ff00ff00ff00ff00ff", &json),
            include_str!("../../tests/fixtures/cross-device-approver-proof.txt").trim());
        assert_ne!(proof(&key, 1_700_000_000_000, "00ff00ff00ff00ff00ff00ff00ff00ff", &json),
            crate::screen_workroom_scope::proof(&key, 1_700_000_000_000, "00ff00ff00ff00ff00ff00ff00ff00ff", &json));
        assert_eq!(code(&"ab".repeat(32)), "ABAB-ABAB");
    }

    #[test]
    fn a_request_is_checked_before_any_sheet() {
        assert!(validate(&ApproverArgs { device_id: "not-a-device".into(), ..args() }).is_err());
        assert!(validate(&ApproverArgs { enrollment_id: ENROLLMENT.to_uppercase(), ..args() }).is_err());
        assert!(validate(&ApproverArgs { fingerprint: "AB".repeat(32), ..args() }).is_err());
        assert!(validate(&ApproverArgs { fingerprint: "ab".repeat(31), ..args() }).is_err());
        assert!(serde_json::from_str::<ApproverArgs>(&format!("{{\"deviceId\":\"{}\",\"enrollmentId\":\"{}\",\"fingerprint\":\"{}\",\"expectedRevision\":3,\"publicKey\":\"x\"}}", DEVICE, ENROLLMENT, "ab".repeat(32))).is_err());
    }

    #[test]
    fn the_signed_route_is_in_the_management_allowlist() {
        assert!(crate::is_allowed_remote_control_management_route("POST", CROSS_DEVICE_APPROVER_ADD_PATH));
        assert!(crate::is_allowed_remote_control_management_route("POST", "/api/remote-control/cross-device-approvers"));
    }
}
