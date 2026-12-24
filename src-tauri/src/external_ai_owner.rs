//! 외부 AI 서비스 스위치 (2026-12-08): only a person at this Mac turns an external AI service on.
//!
//! The runtime capability alone is not enough: it sits in the sidecar's environment, where a same-user process can read
//! it. So every owner operation also carries an HMAC proof made with a key that exists only in this process and in the
//! sidecar it started. The key reaches the sidecar only as ONE answer on the computer-use private link, whose peer the
//! sidecar checks is the installed, signed Main (`external-ai-owner-key`, src/computer_use_bridge.rs). It never enters an
//! environment variable, argv, a file or a log.
//!
//! - `ext-ai-v1` owner writes require the focused main window and one sheet at a time. Enabling or resuming routing uses the
//!   system owner policy, which includes the Mac password. Other writes prefer Touch ID or Watch and use the owner policy
//!   when biometry is unavailable. The sheet names the service and the operation so the owner can check the request.
//! - `external_ai_ui_write` (`ext-ai-ui-v1`): no sheet, the focused main window only — key checks and pending cleanup.
//!
//! The proof is HMAC-SHA256 over `<label>\n<service>\n<operation>\n<issuedAt>\n<nonce>\n<argsJson>`, the same bytes the
//! sidecar checks (src/external-ai/ownerProof.ts).
//!
//! The other direction (2026-12-08 review): an owner body can carry a key (add-key), and the runtime capability that the
//! health proof checks is readable by any same-user process, which could stand in for the sidecar on 127.0.0.1:3001.
//! So Main signs and sends an owner body only (1) while a live primary link of a sidecar it spawned has received the key
//! (checked before any sheet), and (2) after the server on that very TCP connection answers a fresh challenge with
//! HMAC(ownerKey, `ext-ai-peer\n<challenge>`). A server without the key never sees the body.
use hmac::{Hmac, Mac};
use sha2::Sha256;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::OnceLock;

pub(crate) const EXTERNAL_AI_PATH: &str = "/api/agent-runtime/external-ai";
pub(crate) const EXTERNAL_AI_OWNER_PATH: &str = "/api/agent-runtime/external-ai/owner";
const SERVICES: [&str; 2] = ["jev", "tavily"];
const OPERATIONS: [&str; 7] = ["on", "arm", "add-key", "remove-key", "reorder", "set-key", "acknowledge"];
/// Round 2 adds "last-sent".
const UI_OPERATIONS: [&str; 2] = ["check", "cleanup"];
const PROOF_LABEL: &str = "ext-ai-v1";
const UI_TOKEN_LABEL: &str = "ext-ai-ui-v1";
const MAX_ARGS_BYTES: usize = 3_000;
const OWNER_SHEET_SECONDS: u32 = 120;
const PEER_LABEL: &str = "ext-ai-peer";
const NOT_MAC: &str = "외부 AI 서비스는 Mac의 AgentsToZ 앱에서만 켤 수 있습니다.";
const LINK_NOT_READY: &str = "이 앱이 띄운 로컬 서버와 아직 연결되지 않아 바꾸지 않았습니다. 앱을 다시 연 뒤 해 주세요.";
const PEER_UNVERIFIED: &str = "이 앱이 띄운 로컬 서버인지 확인하지 못해 보내지 않았습니다.";
const MAIN_ONLY: &str = "외부 AI 서비스 설정은 이 Mac의 기본 앱 창에서 바꿔 주세요.";

/// Single flight for the owner sheet: a second owner write while one sheet is open is refused at once.
static SHEET_OPEN: AtomicBool = AtomicBool::new(false);
static EXT_AI_KEY: OnceLock<[u8; 32]> = OnceLock::new();

fn owner_key() -> &'static [u8; 32] {
    EXT_AI_KEY.get_or_init(|| {
        let mut key = [0u8; 32];
        getrandom::fill(&mut key).expect("secure randomness for the external AI owner key");
        key
    })
}
pub(crate) fn is_service(service: &str) -> bool { SERVICES.contains(&service) }
fn to_hex(bytes: &[u8]) -> String { bytes.iter().map(|b| format!("{:02x}", b)).collect() }

pub(crate) fn proof_message(label: &str, service: &str, operation: &str, issued_at: u64, nonce: &str, args_json: &str) -> String {
    format!("{}\n{}\n{}\n{}\n{}\n{}", label, service, operation, issued_at, nonce, args_json)
}
pub(crate) fn proof(key: &[u8], label: &str, service: &str, operation: &str, issued_at: u64, nonce: &str, args_json: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC takes any key length");
    mac.update(proof_message(label, service, operation, issued_at, nonce, args_json).as_bytes());
    to_hex(&mac.finalize().into_bytes())
}

/// What the screen asks for. No `Debug`: the args of an add-key hold the key itself.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct OwnerWrite { service: String, operation: String, args: serde_json::Value }

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EnableArgs {
    consent_version: u16,
    expected_epoch: u64,
    expected_revision: String,
}

/// How many live primary private links (sidecars Main spawned) have received the owner key.
pub(crate) struct KeyedLinks(AtomicUsize);
impl KeyedLinks {
    pub(crate) const fn new() -> Self { KeyedLinks(AtomicUsize::new(0)) }
    fn live(&self) -> bool { self.0.load(Ordering::SeqCst) > 0 }
}
static KEYED_LINKS: KeyedLinks = KeyedLinks::new();

/// One primary private link's share of the owner key. It answers the key once; while it lives (the link is served), it
/// counts as a delivery. Dropping it when the link ends withdraws that delivery.
pub(crate) struct OwnerKeyLink { answered: AtomicBool, links: &'static KeyedLinks }
impl OwnerKeyLink {
    #[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
    pub(crate) fn new() -> Self { Self::counted_in(&KEYED_LINKS) }
    fn counted_in(links: &'static KeyedLinks) -> Self { OwnerKeyLink { answered: AtomicBool::new(false), links } }
}
impl Drop for OwnerKeyLink {
    fn drop(&mut self) { if *self.answered.get_mut() { self.links.0.fetch_sub(1, Ordering::SeqCst); } }
}

/// Main's answer to the sidecar's one `external-ai-owner-key` request on a private link: the key once per link (per
/// sidecar spawn), then `{refused:true}` for ever. No sheet.
#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
pub(crate) fn owner_key_answer(link: &OwnerKeyLink) -> serde_json::Value {
    if link.answered.swap(true, Ordering::SeqCst) { return serde_json::json!({"refused": true}); }
    let key = to_hex(owner_key());
    link.links.0.fetch_add(1, Ordering::SeqCst);
    serde_json::json!({"key": key})
}

/// The signing key, only while a live link of a sidecar Main spawned holds it. Never made for a sidecar that never got it.
fn signing_key(links: &KeyedLinks) -> Option<&'static [u8; 32]> {
    if links.live() { EXT_AI_KEY.get() } else { None }
}

pub(crate) fn peer_message(challenge: &str) -> String { format!("{}\n{}", PEER_LABEL, challenge) }
#[cfg(test)]
pub(crate) fn peer_proof(key: &[u8], challenge: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC takes any key length");
    mac.update(peer_message(challenge).as_bytes());
    to_hex(&mac.finalize().into_bytes())
}
/// Exactly `{peerProof: <64 lowercase hex>}` with status 200, equal (in constant time) to the expected proof.
#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
fn peer_answer_ok(key: &[u8], challenge: &str, status: u16, body: &serde_json::Value) -> bool {
    if status != 200 || body.as_object().map(|o| o.len()) != Some(1) { return false; }
    let Some(received) = body.get("peerProof").and_then(serde_json::Value::as_str).and_then(|hex| crate::decode_lower_hex(hex, 32)) else { return false; };
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC takes any key length");
    mac.update(peer_message(challenge).as_bytes());
    mac.verify_slice(&received).is_ok()
}

/// On a stream whose runtime health proof already passed: challenge the server for the owner key, and only when it
/// answers, send the signed body on the same connection. Answers the sidecar's `{status, body}`.
#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
fn send_owner_body<S: Read + Write>(stream: &mut S, capability: &str, key: &[u8], body: &serde_json::Value) -> Result<serde_json::Value, String> {
    let bytes = serde_json::to_vec(body).map_err(|_| "외부 AI 요청이 올바르지 않습니다.".to_string())?;
    if bytes.len() > crate::agent_runtime_request_max_bytes(EXTERNAL_AI_OWNER_PATH) { return Err("외부 AI 요청이 너무 큽니다.".into()); }
    let challenge = { let mut b = [0u8; 32]; getrandom::fill(&mut b).expect("secure randomness"); to_hex(&b) };
    let ask = serde_json::to_vec(&serde_json::json!({"peerChallenge": challenge})).map_err(|e| e.to_string())?;
    let answer = crate::agent_runtime_send(stream, capability, EXTERNAL_AI_OWNER_PATH, "POST", &ask, "keep-alive", 1024)
        .map_err(|_| PEER_UNVERIFIED.to_string())?;
    if !peer_answer_ok(key, &challenge, answer.status, &answer.body) { return Err(PEER_UNVERIFIED.into()); }
    let response = crate::agent_runtime_send(stream, capability, EXTERNAL_AI_OWNER_PATH, "POST", &bytes, "close",
        crate::agent_runtime_response_max_bytes(EXTERNAL_AI_OWNER_PATH))?;
    Ok(serde_json::json!({"status": response.status, "body": response.body}))
}

/// Checked before any sheet: closed services and operations, an object of at most 3000 bytes.
pub(crate) fn validate(write: &OwnerWrite, ui: bool) -> Result<(String, String, String), String> {
    if !SERVICES.contains(&write.service.as_str()) { return Err("지원하지 않는 외부 AI 서비스입니다.".into()); }
    let allowed: &[&str] = if ui { &UI_OPERATIONS } else { &OPERATIONS };
    if !allowed.contains(&write.operation.as_str()) { return Err("지원하지 않는 외부 AI 서비스 변경입니다.".into()); }
    if !write.args.is_object() { return Err("외부 AI 요청이 올바르지 않습니다.".into()); }
    let json = serde_json::to_string(&write.args).map_err(|_| "외부 AI 요청이 올바르지 않습니다.".to_string())?;
    if json.len() > MAX_ARGS_BYTES { return Err("외부 AI 요청이 너무 큽니다.".into()); }
    Ok((write.service.clone(), write.operation.clone(), json))
}

/// The sheet's reason: the service and the operation, never the args.
fn reason(service: &str, operation: &str) -> String {
    format!("외부 AI 서비스 · {}", service_action(service, operation))
}

fn service_action(service: &str, operation: &str) -> String {
    let name = if service == "tavily" { "Tavily" } else { "Jev" };
    let action = match operation {
        "on" => "켜기",
        "arm" => "다시 켜기",
        "add-key" => "키 넣기",
        "remove-key" => "키 빼기",
        "reorder" => "키 순서 바꾸기",
        "set-key" => "키 이름·상한 바꾸기",
        _ => "안내 확인",
    };
    format!("{} {}", name, action)
}

fn enables_routing(operation: &str) -> bool { matches!(operation, "on" | "arm") }

fn checked_enable_writes(writes: Vec<OwnerWrite>) -> Result<Vec<(String, String, String)>, String> {
    let invalid = || "선택한 외부 AI 서비스의 상태를 다시 확인해 주세요.".to_string();
    if writes.is_empty() || writes.len() > SERVICES.len() { return Err(invalid()); }
    let mut checked: Vec<(String, String, String)> = Vec::with_capacity(writes.len());
    for write in writes {
        if !enables_routing(&write.operation)
            || checked.iter().any(|(service, _, _)| *service == write.service) {
            return Err(invalid());
        }
        let args: EnableArgs = serde_json::from_value(write.args.clone()).map_err(|_| invalid())?;
        if args.consent_version == 0 || args.consent_version > 1000 || args.expected_epoch > 9_007_199_254_740_991
            || crate::decode_lower_hex(&args.expected_revision, 8).is_none() {
            return Err(invalid());
        }
        checked.push(validate(&write, false)?);
    }
    Ok(checked)
}

/// view/off: the main window or a Workroom pop-out. Owner and UI operations: the focused main window only.
pub(crate) fn external_ai_operation_allowed(label: &str, focused: bool, operation: Option<&str>) -> bool {
    match operation {
        Some("view" | "off") => label == "main" || crate::workroom_popout::is_workroom_popout_label(label),
        Some(op) if OPERATIONS.contains(&op) || UI_OPERATIONS.contains(&op) => label == "main" && focused,
        _ => false,
    }
}

#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
fn authenticate_sheet(
    allow_mac_password: bool,
    device_owner: impl FnOnce() -> i32,
    biometric: impl FnOnce() -> i32,
) -> Result<(), String> {
    if !allow_mac_password {
        let code = biometric();
        // An unavailable biometric policy can fall back. Cancel, timeout and failure end the request.
        if code != 2 { return sheet_result(code); }
    }
    sheet_result(device_owner())
}

#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
fn sheet_result(code: i32) -> Result<(), String> {
    match code {
        0 => Ok(()),
        1 => Err("소유자 확인을 취소해 바꾸지 않았습니다.".into()),
        2 => Err("이 Mac에서 소유자 확인을 쓸 수 없어 바꾸지 않았습니다.".into()),
        4 => Err("소유자 확인 시간이 지나 바꾸지 않았습니다.".into()),
        _ => Err("소유자 확인에 실패해 바꾸지 않았습니다.".into()),
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{c_char, CString};
    extern "C" {
        fn agentstoz_owner_authenticate_biometric(reason: *const c_char, timeout_seconds: u32) -> i32;
        fn agentstoz_owner_authenticate(reason: *const c_char, timeout_seconds: u32) -> i32;
    }
    pub(super) fn authenticate(reason: &str, allow_mac_password: bool) -> Result<(), String> {
        let text = CString::new(reason).map_err(|_| "확인 문구를 만들지 못했습니다.".to_string())?;
        super::authenticate_sheet(allow_mac_password,
            || unsafe { agentstoz_owner_authenticate(text.as_ptr(), super::OWNER_SHEET_SECONDS) },
            || unsafe { agentstoz_owner_authenticate_biometric(text.as_ptr(), super::OWNER_SHEET_SECONDS) },
        )
    }
}

/// Held while a sheet is open; dropping it lets the next owner write ask.
struct SheetGuard;
impl SheetGuard {
    fn take() -> Option<Self> { if SHEET_OPEN.swap(true, Ordering::SeqCst) { None } else { Some(SheetGuard) } }
}
impl Drop for SheetGuard { fn drop(&mut self) { SHEET_OPEN.store(false, Ordering::SeqCst); } }

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}
fn nonce() -> String { let mut b = [0u8; 16]; getrandom::fill(&mut b).expect("secure randomness"); to_hex(&b) }
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn signed_body(key: &[u8], label: &str, service: &str, operation: &str, args_json: &str) -> serde_json::Value {
    let issued_at = now_ms();
    let nonce = nonce();
    let proof = proof(key, label, service, operation, issued_at, &nonce, args_json);
    serde_json::json!({"service": service, "ownerOperation": operation, "argsJson": args_json, "issuedAt": issued_at,
        "nonce": nonce, "label": label, "proof": proof})
}
fn capability(state: &tauri::State<'_, crate::AppState>) -> Result<String, String> {
    state.agent_runtime_capability.lock().unwrap_or_else(|e| e.into_inner()).clone()
        .ok_or_else(|| "에이전트 런타임 보안 연결을 준비하지 못했습니다.".to_string())
}

/// One owner sheet, then the signed operation. Answers the sidecar's `{status, body}` as the runtime proxy does.
#[tauri::command]
pub(crate) async fn external_ai_owner_write(write: OwnerWrite, window: tauri::WebviewWindow, state: tauri::State<'_, crate::AppState>) -> Result<serde_json::Value, String> {
    if !cfg!(target_os = "macos") { return Err(NOT_MAC.into()); }
    let focused = window.is_focused().unwrap_or(false);
    if !OPERATIONS.contains(&write.operation.as_str()) || !external_ai_operation_allowed(window.label(), focused, Some(write.operation.as_str())) {
        return Err(MAIN_ONLY.into());
    }
    let (service, operation, args_json) = validate(&write, false)?;
    let capability = capability(&state)?;
    // Before any sheet: no owner body is signed unless a sidecar this Main spawned holds the key on a live link.
    let key = signing_key(&KEYED_LINKS).ok_or_else(|| LINK_NOT_READY.to_string())?;
    let guard = SheetGuard::take().ok_or_else(|| "다른 확인 창이 이미 열려 있습니다. 그 창을 먼저 마쳐 주세요.".to_string())?;
    // The sheet follows the active app: bring the asking window forward first (as the seat writes do).
    let _ = window.unminimize();
    let _ = window.set_focus();
    tauri::async_runtime::spawn_blocking(move || -> Result<serde_json::Value, String> {
        let _guard = guard;
        #[cfg(target_os = "macos")]
        {
            mac::authenticate(&reason(&service, &operation), enables_routing(&operation))?;
            let mut stream = crate::authenticated_agent_runtime_stream(&capability)?;
            send_owner_body(&mut stream, &capability, key, &signed_body(key, PROOF_LABEL, &service, &operation, &args_json))
        }
        #[cfg(not(target_os = "macos"))]
        { let _ = (&capability, key, &service, &operation, &args_json, reason(&service, &operation)); Err(NOT_MAC.into()) }
    }).await.map_err(|e| format!("외부 AI 서비스 변경 작업을 완료하지 못했습니다: {}", e))?
}

/// One password-capable macOS owner sheet for the exact reviewed services. Each result comes from the
/// existing owner route, which rechecks that service's consent, key revision and disable epoch.
#[tauri::command]
pub(crate) async fn external_ai_owner_enable_selected(
    writes: Vec<OwnerWrite>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, crate::AppState>,
) -> Result<serde_json::Value, String> {
    if !cfg!(target_os = "macos") { return Err(NOT_MAC.into()); }
    if !external_ai_operation_allowed(window.label(), window.is_focused().unwrap_or(false), Some("on")) {
        return Err(MAIN_ONLY.into());
    }
    let checked = checked_enable_writes(writes)?;
    let names = checked.iter().map(|(service, operation, _)| service_action(service, operation)).collect::<Vec<_>>();
    let reason = format!("선택한 외부 AI 서비스 · {}", names.join(", "));
    let capability = capability(&state)?;
    let key = signing_key(&KEYED_LINKS).ok_or_else(|| LINK_NOT_READY.to_string())?;
    let guard = SheetGuard::take().ok_or_else(|| "다른 확인 창이 이미 열려 있습니다. 그 창을 먼저 마쳐 주세요.".to_string())?;
    let _ = window.unminimize();
    let _ = window.set_focus();
    tauri::async_runtime::spawn_blocking(move || -> Result<serde_json::Value, String> {
        let _guard = guard;
        #[cfg(target_os = "macos")]
        {
            mac::authenticate(&reason, true)?;
            let mut results = Vec::with_capacity(checked.len());
            for (service, operation, args_json) in checked {
                let result = (|| {
                    if signing_key(&KEYED_LINKS).is_none() { return Err(LINK_NOT_READY.to_string()); }
                    let mut stream = crate::authenticated_agent_runtime_stream(&capability)?;
                    send_owner_body(&mut stream, &capability, key,
                        &signed_body(key, PROOF_LABEL, &service, &operation, &args_json))
                })();
                results.push(match result {
                    Ok(mut receipt) => { receipt["service"] = service.into(); receipt }
                    Err(error) => serde_json::json!({"service": service, "error": error}),
                });
            }
            Ok(serde_json::json!({"results": results}))
        }
        #[cfg(not(target_os = "macos"))]
        { let _ = (&capability, key, checked, reason); Err(NOT_MAC.into()) }
    }).await.map_err(|e| format!("외부 AI 서비스의 적용 결과를 확인하지 못했습니다: {}", e))?
}

/// A key check or pending cleanup: no sheet, but only from the focused main window, signed `ext-ai-ui-v1`.
#[tauri::command]
pub(crate) async fn external_ai_ui_write(write: OwnerWrite, window: tauri::WebviewWindow, state: tauri::State<'_, crate::AppState>) -> Result<serde_json::Value, String> {
    if !cfg!(target_os = "macos") { return Err(NOT_MAC.into()); }
    let focused = window.is_focused().unwrap_or(false);
    if !UI_OPERATIONS.contains(&write.operation.as_str()) || !external_ai_operation_allowed(window.label(), focused, Some(write.operation.as_str())) {
        return Err(MAIN_ONLY.into());
    }
    let (service, operation, args_json) = validate(&write, true)?;
    let capability = capability(&state)?;
    let key = signing_key(&KEYED_LINKS).ok_or_else(|| LINK_NOT_READY.to_string())?;
    tauri::async_runtime::spawn_blocking(move || -> Result<serde_json::Value, String> {
        #[cfg(target_os = "macos")]
        {
            let mut stream = crate::authenticated_agent_runtime_stream(&capability)?;
            send_owner_body(&mut stream, &capability, key, &signed_body(key, UI_TOKEN_LABEL, &service, &operation, &args_json))
        }
        #[cfg(not(target_os = "macos"))]
        { let _ = (&capability, key, &service, &operation, &args_json); Err(NOT_MAC.into()) }
    }).await.map_err(|e| format!("외부 AI 서비스 요청을 완료하지 못했습니다: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;
    fn write(service: &str, operation: &str, args: serde_json::Value) -> OwnerWrite {
        OwnerWrite { service: service.into(), operation: operation.into(), args }
    }

    #[test]
    fn proof_matches_the_shared_vector() {
        // The same vector is checked by the sidecar (tests/external-ai-owner-proof.test.ts).
        let key = [7u8; 32];
        assert_eq!(proof_message("ext-ai-v1", "tavily", "on", 1_700_000_000_000, "00ff", "{\"consentVersion\":1}"),
            "ext-ai-v1\ntavily\non\n1700000000000\n00ff\n{\"consentVersion\":1}");
        assert_eq!(proof(&key, "ext-ai-v1", "tavily", "on", 1_700_000_000_000, "00ff", "{\"consentVersion\":1}"),
            include_str!("../../tests/fixtures/external-ai-owner-proof.txt").trim());
        // Never another label: a UI token or a seat proof of the same bytes differs.
        assert_ne!(proof(&key, "ext-ai-ui-v1", "tavily", "on", 1_700_000_000_000, "00ff", "{\"consentVersion\":1}"),
            include_str!("../../tests/fixtures/external-ai-owner-proof.txt").trim());
        assert_ne!(proof(&key, "ext-ai-v1", "tavily", "on", 1_700_000_000_000, "00ff", "{\"consentVersion\":1}"),
            crate::community_seat_write::proof(&key, "on", 1_700_000_000_000, "00ff", "{\"consentVersion\":1}"));
    }

    #[test]
    fn requests_are_checked_before_any_sheet() {
        assert!(validate(&write("openai", "on", serde_json::json!({})), false).is_err());
        assert!(validate(&write("tavily", "delete-all", serde_json::json!({})), false).is_err());
        assert!(validate(&write("tavily", "check", serde_json::json!({})), false).is_err());
        assert!(validate(&write("tavily", "on", serde_json::json!({})), true).is_err());
        assert!(validate(&write("tavily", "on", serde_json::json!("x")), false).is_err());
        assert!(validate(&write("tavily", "on", serde_json::json!([1])), false).is_err());
        assert!(validate(&write("tavily", "add-key", serde_json::json!({"label": "가".repeat(1100)})), false).is_err());
        assert_eq!(validate(&write("jev", "arm", serde_json::json!({"expectedEpoch": 0})), false).unwrap(),
            ("jev".to_string(), "arm".to_string(), "{\"expectedEpoch\":0}".to_string()));
        assert_eq!(validate(&write("tavily", "cleanup", serde_json::json!({})), true).unwrap().1, "cleanup");
        assert!(serde_json::from_str::<OwnerWrite>("{\"service\":\"tavily\",\"operation\":\"on\",\"args\":{},\"label\":\"ext-ai-v1\"}").is_err());
        assert!(serde_json::from_str::<OwnerWrite>("{\"service\":\"tavily\",\"operation\":\"on\"}").is_err());
        assert!(serde_json::from_str::<OwnerWrite>("{\"service\":\"tavily\",\"operation\":\"on\",\"args\":{}}").is_ok());
        assert_eq!(reason("tavily", "on"), "외부 AI 서비스 · Tavily 켜기");
        assert_eq!(reason("jev", "arm"), "외부 AI 서비스 · Jev 다시 켜기");
        assert!(!reason("tavily", "add-key").contains('{'));
    }

    #[test]
    fn selected_enable_checks_every_service_and_its_snapshot_before_the_sheet() {
        let args = serde_json::json!({"consentVersion": 4, "expectedEpoch": 0, "expectedRevision": "0123456789abcdef"});
        let two = checked_enable_writes(vec![
            write("jev", "arm", args.clone()),
            write("tavily", "on", serde_json::json!({"consentVersion": 1, "expectedEpoch": 2, "expectedRevision": "fedcba9876543210"})),
        ]).unwrap();
        assert_eq!(two.len(), 2);
        assert_eq!(two[0].0, "jev");
        assert_eq!(two[0].1, "arm");
        assert_eq!(serde_json::from_str::<serde_json::Value>(&two[0].2).unwrap(), args);
        assert!(checked_enable_writes(vec![]).is_err());
        assert!(checked_enable_writes(vec![write("jev", "arm", args.clone()), write("jev", "on", args.clone())]).is_err());
        for (service, operation) in [("openai", "on"), ("jev", "check"), ("tavily", "off"), ("jev", "add-key")] {
            assert!(checked_enable_writes(vec![write(service, operation, args.clone())]).is_err());
        }
        for (field, value) in [
            ("expectedEpoch", serde_json::json!(9_007_199_254_740_992u64)),
            ("expectedRevision", serde_json::json!("0123456789ABCDEF")),
            ("consentVersion", serde_json::json!(0)),
            ("key", serde_json::json!("unexpected")),
        ] {
            let mut invalid = args.clone();
            invalid[field] = value;
            assert!(checked_enable_writes(vec![write("jev", "on", invalid)]).is_err(), "{field}");
        }
    }

    #[test]
    fn owner_and_ui_operations_need_the_focused_main_window() {
        for operation in OPERATIONS.iter().chain(UI_OPERATIONS.iter()) {
            assert!(external_ai_operation_allowed("main", true, Some(operation)), "{operation}");
            assert!(!external_ai_operation_allowed("main", false, Some(operation)), "{operation}");
            for label in ["workroom-1", crate::browser_window::LABEL, crate::voice_popout::LABEL, crate::HELPDESK_TOOL_SETUP_WINDOW, "remote"] {
                assert!(!external_ai_operation_allowed(label, true, Some(operation)), "{label} {operation}");
            }
        }
        for operation in ["view", "off"] {
            assert!(external_ai_operation_allowed("main", false, Some(operation)));
            assert!(external_ai_operation_allowed("workroom-12", false, Some(operation)));
            assert!(!external_ai_operation_allowed(crate::voice_popout::LABEL, true, Some(operation)));
            assert!(!external_ai_operation_allowed(crate::browser_window::LABEL, true, Some(operation)));
        }
        assert!(!external_ai_operation_allowed("main", true, Some("last-sent")));
        assert!(!external_ai_operation_allowed("main", true, None));
    }

    #[test]
    fn the_key_is_answered_once_per_link_and_is_the_signing_key() {
        let link = OwnerKeyLink::new();
        let first = owner_key_answer(&link);
        let hex = first.get("key").and_then(|v| v.as_str()).unwrap().to_string();
        assert_eq!(first.as_object().unwrap().len(), 1);
        assert!(hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));
        let decoded: Vec<u8> = (0..32).map(|i| u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).unwrap()).collect();
        assert_eq!(proof(&decoded, PROOF_LABEL, "tavily", "on", 1, "00", "{}"), proof(owner_key(), PROOF_LABEL, "tavily", "on", 1, "00", "{}"));
        assert_eq!(owner_key_answer(&link), serde_json::json!({"refused": true}));
        assert_eq!(owner_key_answer(&link), serde_json::json!({"refused": true}));
        // A new sidecar spawn has a new link: it is answered once again.
        assert!(owner_key_answer(&OwnerKeyLink::new()).get("key").is_some());
    }

    #[test]
    fn the_peer_proof_matches_the_shared_vector_and_is_never_an_owner_proof() {
        // The same vector is checked by the sidecar (tests/external-ai-management.test.ts).
        let key = [7u8; 32];
        let challenge = "00ff".repeat(16);
        assert_eq!(peer_message(&challenge), format!("ext-ai-peer\n{}", challenge));
        assert_eq!(peer_proof(&key, &challenge), include_str!("../../tests/fixtures/external-ai-peer-proof.txt").trim());
        assert_ne!(peer_proof(&key, &challenge), proof(&key, PROOF_LABEL, "tavily", "on", 1, "00", "{}"));
    }

    #[test]
    fn owner_bodies_are_signed_only_while_a_live_link_of_a_spawned_sidecar_holds_the_key() {
        // A process-wide count would race with other tests: each case counts into its own set.
        let links: &'static KeyedLinks = Box::leak(Box::new(KeyedLinks::new()));
        assert!(signing_key(links).is_none(), "no sidecar has received the key yet");
        let first = OwnerKeyLink::counted_in(links);
        assert!(signing_key(links).is_none(), "a link that never asked holds nothing");
        assert!(owner_key_answer(&first).get("key").is_some());
        assert_eq!(signing_key(links), Some(owner_key()));
        // A second ask on the same link is refused and does not count twice.
        assert_eq!(owner_key_answer(&first), serde_json::json!({"refused": true}));
        let second = OwnerKeyLink::counted_in(links);
        assert!(owner_key_answer(&second).get("key").is_some());
        drop(first);
        assert!(signing_key(links).is_some(), "the other live link still holds it");
        drop(second);
        assert!(signing_key(links).is_none(), "every link that held the key has ended");
        // A link that never received the key withdraws nothing when it ends.
        drop(OwnerKeyLink::counted_in(links));
        assert_eq!(links.0.load(Ordering::SeqCst), 0);
    }

    /// A stand-in for whatever listens on 127.0.0.1:3001 after the health proof: it answers each request it was sent.
    enum Peer { HoldsKey([u8; 32]), WrongKey, Refuses, ExtraField, Closes }
    struct FakeServer { peer: Peer, written: Vec<u8>, answered: usize, pending: Vec<u8> }
    impl FakeServer {
        fn new(peer: Peer) -> Self { FakeServer { peer, written: Vec::new(), answered: 0, pending: Vec::new() } }
        fn requests(&self) -> Vec<serde_json::Value> {
            let mut out = Vec::new();
            let mut rest: &[u8] = &self.written;
            while let Some(end) = rest.windows(4).position(|w| w == b"\r\n\r\n") {
                let head = std::str::from_utf8(&rest[..end]).unwrap();
                let length: usize = head.lines().find_map(|l| l.strip_prefix("Content-Length: ")).unwrap().parse().unwrap();
                let body = &rest[end + 4..end + 4 + length];
                out.push(serde_json::from_slice(body).unwrap());
                rest = &rest[end + 4 + length..];
            }
            out
        }
    }
    impl Write for FakeServer {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> { self.written.extend_from_slice(buf); Ok(buf.len()) }
        fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
    }
    impl Read for FakeServer {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            if self.pending.is_empty() {
                let request = self.requests().get(self.answered).cloned().expect("a read follows a request");
                self.answered += 1;
                let (status, body) = match (request.get("peerChallenge").and_then(|v| v.as_str()), &self.peer) {
                    (_, Peer::Closes) => return Ok(0),
                    (Some(c), Peer::HoldsKey(key)) => (200, serde_json::json!({"peerProof": peer_proof(key, c)})),
                    (Some(c), Peer::WrongKey) => (200, serde_json::json!({"peerProof": peer_proof(&[1u8; 32], c)})),
                    (Some(_), Peer::Refuses) => (403, serde_json::json!({"code": "EXT_AI_OWNER_UNAVAILABLE"})),
                    (Some(c), Peer::ExtraField) => (200, serde_json::json!({"peerProof": peer_proof(owner_key(), c), "x": 1})),
                    (None, _) => (200, serde_json::json!({"ok": true})),
                };
                let text = body.to_string();
                self.pending = format!("HTTP/1.1 {} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}", status, text.len(), text).into_bytes();
            }
            let n = buf.len().min(self.pending.len());
            buf[..n].copy_from_slice(&self.pending[..n]);
            self.pending.drain(..n);
            Ok(n)
        }
    }

    #[test]
    fn the_owner_body_goes_only_to_a_server_that_proves_it_holds_the_key() {
        let key = *owner_key();
        let capability = "c".repeat(64);
        // A fake key, obviously not real: it must never reach a server that cannot answer the challenge.
        let args = "{\"key\":\"tvly-FAKE-TEST-KEY-q7Wm3Zp9Lx2Rk5Nv8Ty4\",\"label\":\"x\",\"expectedRevision\":\"0000000000000000\"}";
        let body = signed_body(&key, PROOF_LABEL, "tavily", "add-key", args);
        let mut real = FakeServer::new(Peer::HoldsKey(key));
        let answer = send_owner_body(&mut real, &capability, &key, &body).unwrap();
        assert_eq!(answer, serde_json::json!({"status": 200, "body": {"ok": true}}));
        let sent = real.requests();
        assert_eq!(sent.len(), 2);
        assert_eq!(sent[0].as_object().unwrap().len(), 1);
        assert!(sent[0]["peerChallenge"].as_str().is_some_and(|c| c.len() == 64));
        assert_eq!(sent[1], body);
        let text = String::from_utf8(real.written.clone()).unwrap();
        assert!(text.contains("Connection: keep-alive\r\n") && text.contains("Connection: close\r\n"));
        for peer in [Peer::WrongKey, Peer::Refuses, Peer::ExtraField, Peer::Closes] {
            let mut impostor = FakeServer::new(peer);
            assert_eq!(send_owner_body(&mut impostor, &capability, &key, &body).unwrap_err(), PEER_UNVERIFIED);
            let written = String::from_utf8(impostor.written.clone()).unwrap();
            assert!(!written.contains("tvly-FAKE-TEST-KEY"), "the key never reaches an unproven server");
            assert!(!written.contains("ownerOperation"), "no owner body at all");
            assert_eq!(impostor.answered, 1);
        }
    }

    #[test]
    fn one_sheet_at_a_time_and_a_cancel_never_falls_through_to_the_password() {
        let first = SheetGuard::take().expect("no sheet is open yet");
        assert!(SheetGuard::take().is_none());
        drop(first);
        let again = SheetGuard::take();
        assert!(again.is_some());
        drop(again);
        for code in [0, 1, 3, 4, 5] {
            let result = authenticate_sheet(false, || panic!("must not open another sheet"), || code);
            assert_eq!(result, sheet_result(code));
        }
        assert!(authenticate_sheet(false, || 0, || 2).is_ok());
    }

    #[test]
    fn enabling_or_resuming_routing_starts_with_the_password_capable_owner_policy() {
        for operation in OPERATIONS {
            assert_eq!(enables_routing(operation), operation == "on" || operation == "arm");
        }
        for operation in ["on", "arm"] {
            let no_biometric_only_sheet = || panic!("routing must offer the system password policy first");
            assert!(authenticate_sheet(enables_routing(operation), || 0, no_biometric_only_sheet).is_ok());
            let cancelled = authenticate_sheet(enables_routing(operation), || 1, no_biometric_only_sheet);
            assert!(cancelled.unwrap_err().contains("취소"));
        }
    }
}
