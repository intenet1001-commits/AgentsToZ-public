//! The Windows Viewer (docs/design/windows-screen-2026-11-08/DESIGN.md 4단계): this PC sees and, under desktop trust,
//! controls a community Mac. The protocol lives in the `agentstoz-screen-community` crate; this module adds the TPM keys,
//! the registration file, the windows and the safety guard.
//!
//! - A session starts only from 「화면 보기」 on a Mac row of the main window or 「아젠투지 대화」, after Windows Hello
//!   (`open_for_mac`). Nothing else starts one: the session window's commands can only feed or end its own session.
//! - Each session window is labeled `screen-viewer-<device id>`; its commands find the session by that label, never by
//!   anything the page sends. The private keys and every signature stay here; the page gets pictures and state.
//! - Window close, lock, sleep and a user switch end the session; a focus loss lifts held keys and buttons. Nothing
//!   reconnects (viewer.rs).
//! - 「다른 Mac 화면 보기」 opens the registration window (`screen-viewer`). A request waits for a person to approve it on
//!   a community management device; nothing here approves anything.

use std::collections::HashMap;
use std::io::Read;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::Duration;

use agentstoz_screen_community as community;
use community::access::{AccessError, Authority, Signer};
use community::enrollment::{self, AccessPlan, EnrollmentState, LegacyUpgradeError, Progress, VIEWER_CAPABILITIES};
use community::screen::{InputEvent, KeyboardAction, MouseButton, VideoFrame};
use community::tpm::{hello, KeyRole, TpmKey};
use community::viewer::{Ended, Event, Network, Session, SharedSigner, Timings, ViewerControl};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::Manager;

pub(crate) const HOME_LABEL: &str = "screen-viewer";
const SESSION_PREFIX: &str = "screen-viewer-";

/// The public community deployment, fixed at build time like the Mac's sealed `AgentsToZCommunityConfigurationV1`:
/// `{"origin":…,"issuerPublicKey":…,"profileId":…}` (scripts/communityBuildConfig.ts). Never read at run time.
const COMMUNITY_CONFIG: Option<&str> = option_env!("AGENTSTOZ_COMMUNITY_CONFIG");

const NOT_CONFIGURED: &str = "이 빌드에는 커뮤니티 설정이 없어 Mac 화면 보기를 쓸 수 없습니다. 커뮤니티 설정으로 만든 설치본에서 다시 여세요.";
const NOT_REGISTERED: &str = "이 PC가 아직 화면 보기 기기로 등록되지 않았습니다. 열린 등록 창에서 등록을 요청하고, 관리 기기에서 승인을 받은 뒤 다시 누르세요.";
const HELLO_MESSAGE: &str = "AgentsToZ: Mac 화면 보기를 시작합니다";
const REGISTER_MESSAGE: &str = "AgentsToZ: 이 PC를 화면 보기 기기로 등록 요청합니다";

fn parse_config(text: &str) -> Option<Authority> {
    let value: Value = serde_json::from_str(text).ok()?;
    let o = value.as_object()?;
    let mut keys: Vec<&str> = o.keys().map(String::as_str).collect();
    keys.sort_unstable();
    if keys != ["issuerPublicKey", "origin", "profileId"] {
        return None;
    }
    Authority::new(o["origin"].as_str()?, o["issuerPublicKey"].as_str()?, o["profileId"].as_str()?).ok()
}

fn authority() -> Option<Authority> {
    COMMUNITY_CONFIG.and_then(parse_config)
}

pub(crate) fn configured() -> bool {
    authority().is_some()
}

fn describe(error: &AccessError) -> String {
    match error {
        AccessError::Service(code) if code == "UNAVAILABLE" => "커뮤니티 서버에 연결하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 누르세요.".into(),
        AccessError::Service(code) => format!("커뮤니티가 요청을 거절했습니다 ({code})."),
        AccessError::Signer(code) if code == "HELLO_CANCELED" => "Windows Hello 확인을 취소했습니다.".into(),
        AccessError::Signer(code) if code.starts_with("HELLO") => format!("Windows Hello로 확인하지 못했습니다 ({code}). Windows 설정에서 Hello를 켠 뒤 다시 누르세요."),
        AccessError::Signer(code) => format!("이 PC의 TPM 키를 쓸 수 없습니다 ({code})."),
        _ => "커뮤니티 응답이 이 PC의 등록과 맞지 않습니다. 잠시 뒤 다시 누르세요.".into(),
    }
}

// MARK: Registration

fn state_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("screen-viewer").join("enrollment.json"))
}

const REGISTRATION_READ_FAILED: &str = "화면 보기 등록 파일을 읽지 못했습니다. 지우지 말고 관리자에게 알려 주세요.";
const KEYS_DIFFER: &str = "기존 등록과 이 PC의 TPM 키가 일치하지 않습니다.";
const LEGACY_WAITING: &str = "이전 빌드에서 보낸 등록 요청이 아직 승인을 기다립니다. 관리 기기에서 처리한 뒤 다시 누르세요.";
const LEGACY_NOT_SAVED: &str = "화면 보기 등록 파일을 새 형식으로 저장하지 못했습니다. 같은 폴더의 파일을 지우지 말고 관리자에게 알려 주세요.";

/// The file's exact bytes (kept for a backup) and its JSON.
fn read_registration(app: &tauri::AppHandle) -> Result<Option<(Vec<u8>, Value)>, String> {
    let path = state_path(app)?;
    let file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("화면 보기 등록 파일을 읽지 못했습니다: {e}")),
    };
    const MAX_BYTES: u64 = 256 * 1024;
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut bytes).map_err(|_| REGISTRATION_READ_FAILED.to_owned())?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(REGISTRATION_READ_FAILED.into());
    }
    let value: Value = serde_json::from_slice(&bytes).map_err(|_| REGISTRATION_READ_FAILED.to_owned())?;
    Ok(Some((bytes, value)))
}

/// The journal a write starts from (등록 요청, OPS 등록 요청). Version 1 is read as is. A version 2–4 file from an older
/// Windows build becomes version 1 for the same device ID, TPM keys and enrollment (`enrollment::upgrade_legacy`: it
/// opens the existing keys only, and asks the issuer read-only when that build left a request open), and is written
/// only after a byte-exact backup beside it (`journal_file::replace_with_backup`). Anything else is refused untouched.
fn load_for_write(app: &tauri::AppHandle, authority: &Authority) -> Result<EnrollmentState, String> {
    let Some((original, value)) = read_registration(app)? else {
        return Ok(EnrollmentState::new(community::value::new_id()));
    };
    if value["version"] == 1 {
        return EnrollmentState::from_value(&value).map_err(|_| REGISTRATION_READ_FAILED.into());
    }
    let journal = EnrollmentState::from_legacy(&value, &authority.profile_id).map_err(|_| REGISTRATION_READ_FAILED.to_owned())?;
    let open_keys = || -> Result<[TpmKey; 3], AccessError> {
        Ok([
            TpmKey::open(KeyRole::Host, &authority.profile_id)?,
            TpmKey::open(KeyRole::Owner, &authority.profile_id)?,
            TpmKey::open(KeyRole::Operation, &authority.profile_id)?,
        ])
    };
    let post = |envelope: &community::access::Envelope, id: &str| community::net::post(authority, envelope, id);
    let state = enrollment::upgrade_legacy(&journal, authority, open_keys, &post, community::net::now_ms()).map_err(|e| match e {
        LegacyUpgradeError::KeysDiffer => KEYS_DIFFER.to_owned(),
        LegacyUpgradeError::StillWaiting => LEGACY_WAITING.to_owned(),
        LegacyUpgradeError::Access(e) => describe(&e),
    })?;
    let next = state.journal_bytes().map_err(|_| REGISTRATION_READ_FAILED.to_owned())?;
    community::journal_file::replace_with_backup(&state_path(app)?, &original, journal.version(), &next)
        .map_err(|_| LEGACY_NOT_SAVED.to_owned())?;
    Ok(state)
}

/// Reads without writing. A version 2–4 journal is shown from its approved plan only (`approved_viewer_snapshot`) and
/// is never saved here; only `load_for_write` turns it into version 1.
fn load_for_viewing(app: &tauri::AppHandle, authority: &Authority) -> Result<(EnrollmentState, bool), String> {
    let Some((_, value)) = read_registration(app)? else {
        return Ok((EnrollmentState::new(community::value::new_id()), true));
    };
    if value["version"] == 1 {
        return EnrollmentState::from_value(&value).map(|state| (state, true)).map_err(|_| REGISTRATION_READ_FAILED.into());
    }
    EnrollmentState::approved_viewer_snapshot(&value, &authority.profile_id)
        .map(|state| (state, false)).map_err(|_| REGISTRATION_READ_FAILED.into())
}

/// Replaces the file whole: written beside it, then renamed over it.
fn save(app: &tauri::AppHandle, state: &EnrollmentState) -> Result<(), AccessError> {
    let path = state_path(app).map_err(|_| AccessError::Malformed)?;
    let failed = |_| AccessError::Signer("STATE_NOT_SAVED".into());
    std::fs::create_dir_all(path.parent().ok_or(AccessError::Malformed)?).map_err(failed)?;
    let temporary = path.with_extension("json.new");
    std::fs::write(&temporary, serde_json::to_vec_pretty(&state.to_value()).map_err(|_| AccessError::Malformed)?).map_err(failed)?;
    std::fs::rename(&temporary, &path).map_err(failed)
}

static REGISTRATION: Mutex<()> = Mutex::new(());

fn registration() -> MutexGuard<'static, ()> {
    REGISTRATION.lock().unwrap_or_else(|e| e.into_inner())
}

fn default_name() -> String {
    std::env::var("COMPUTERNAME").ok().filter(|n| community::value::is_name(n)).unwrap_or_else(|| "Windows PC".into())
}

fn state_view(state: &EnrollmentState, progress: Option<&Progress>, error: Option<String>) -> Value {
    let is_ops = state.plan.as_ref().is_some_and(|plan| plan.component.is_some());
    let status = match progress {
        Some(Progress::Registered(_)) => "registered",
        Some(Progress::Waiting(_)) => "waiting",
        Some(Progress::NotRequested) => "not-requested",
        None if state.in_flight.is_some() => "unknown",
        None if state.prepared.is_some() => "waiting",
        None if is_ops && state.ops_approval_recorded() => "registered",
        None if !is_ops && state.enrolled.is_some() => "registered",
        None => "not-requested",
    };
    let expires_at = match progress {
        Some(Progress::Waiting(p)) => Some(p.expires_at),
        _ => state.prepared.as_ref().map(|p| p.expires_at),
    };
    let waiting = match progress {
        Some(Progress::Waiting(prepared)) => Some(prepared),
        None if status == "waiting" => state.prepared.as_ref(),
        _ => None,
    };
    let registration_code = waiting.zip(state.plan.as_ref())
        .filter(|(_, plan)| plan.device_id == state.device_id)
        .and_then(|(prepared, plan)| prepared.registration_code(plan, community::net::now_ms()));
    json!({
        "configured": true,
        "deviceId": state.device_id,
        "name": state.plan.as_ref().map(|p| p.name.clone()).unwrap_or_else(default_name),
        "status": if is_ops { if state.enrolled.is_some() { "registered" } else { "not-requested" } } else { status },
        "opsStatus": is_ops.then_some(status),
        "expiresAt": expires_at,
        "registrationCode": registration_code,
        "error": error,
    })
}

fn state_view_with_local_ops(state: &EnrollmentState, progress: Option<&Progress>, error: Option<String>) -> Value {
    let mut view = state_view(state, progress, error);
    if view["opsStatus"] == "registered" && has_local_ops_activation(state) {
        view["opsActivated"] = json!(true);
    }
    view
}

fn home_only(window: &tauri::Window) -> Result<(), String> {
    if window.label() == HOME_LABEL { Ok(()) } else { Err("화면 보기 등록 창에서만 쓸 수 있습니다.".into()) }
}

fn hwnd(window: &tauri::Window) -> isize {
    window.hwnd().map(|h| h.0 as isize).unwrap_or(0)
}

/// Reads the registration file and checks local activation for an approved OPS plan.
#[tauri::command]
pub(crate) async fn windows_viewer_state(window: tauri::Window) -> Result<Value, String> {
    home_only(&window)?;
    let Some(authority) = authority() else {
        return Ok(json!({"configured": false, "error": NOT_CONFIGURED}));
    };
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = registration();
        load_for_viewing(&app, &authority).map(|(state, _)| state_view_with_local_ops(&state, None, None))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Reads where the stored request stands (read-only lookups signed by the host key).
#[tauri::command]
pub(crate) async fn windows_viewer_refresh(window: tauri::Window) -> Result<Value, String> {
    home_only(&window)?;
    let authority = authority().ok_or(NOT_CONFIGURED)?;
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = registration();
        let (mut state, may_save) = load_for_viewing(&app, &authority)?;
        if state.plan.is_none() { return Ok(state_view(&state, Some(&Progress::NotRequested), None)); }
        let host = TpmKey::open(KeyRole::Host, &authority.profile_id).map_err(|e| describe(&e))?;
        let post = |envelope: &community::access::Envelope, id: &str| community::net::post(&authority, envelope, id);
        let mut store = |s: &EnrollmentState| if may_save { save(&app, s) } else { Ok(()) };
        match enrollment::refresh(&mut state, &mut store, &authority, &host, &post, community::net::now_ms()) {
            Ok(progress) => Ok(state_view_with_local_ops(&state, Some(&progress), None)),
            Err(e) => Ok(state_view_with_local_ops(&state, None, Some(describe(&e)))),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 「등록 요청」: Windows Hello, then one `prepare` for this PC's three TPM keys (or the read-back of an earlier one).
#[tauri::command]
pub(crate) async fn windows_viewer_register(window: tauri::Window, name: String) -> Result<Value, String> {
    home_only(&window)?;
    let authority = authority().ok_or(NOT_CONFIGURED)?;
    let name = name.trim().to_owned();
    if !community::value::is_name(&name) {
        return Err("기기 이름을 확인하세요(1~64자, 앞뒤 공백 없이).".into());
    }
    let (app, handle) = (window.app_handle().clone(), hwnd(&window));
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = registration();
        let mut state = load_for_write(&app, &authority)?;
        if state.plan.as_ref().is_some_and(|plan| plan.component.is_some()) {
            return Err("이 기기의 OPS 등록 상태는 새로고침으로 확인하세요.".into());
        }
        hello::require(handle, REGISTER_MESSAGE).map_err(|e| describe(&e))?;
        let (host, owner, operation) = open_registration_keys(&authority, &state)?;
        let plan = AccessPlan::desktop(&authority.profile_id, &state.device_id, &name, &host.public_key(), &owner.public_key(), &operation.public_key(), VIEWER_CAPABILITIES)
            .map_err(|e| describe(&e))?;
        let post = |envelope: &community::access::Envelope, id: &str| community::net::post(&authority, envelope, id);
        let mut store = |s: &EnrollmentState| save(&app, s);
        match enrollment::request(&mut state, &mut store, &authority, &host, plan, &post, community::net::now_ms()) {
            Ok(progress) => Ok(state_view(&state, Some(&progress), None)),
            Err(e) => Ok(state_view(&state, None, Some(describe(&e)))),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

fn open_registration_keys(authority: &Authority, state: &EnrollmentState) -> Result<(TpmKey, TpmKey, TpmKey), String> {
    let open = |role| {
        let key = if state.plan.is_some() || state.enrolled.is_some() {
            TpmKey::open(role, &authority.profile_id)
        } else {
            TpmKey::open_or_create(role, &authority.profile_id)
        };
        key.map_err(|e| describe(&e))
    };
    Ok((open(KeyRole::Host)?, open(KeyRole::Owner)?, open(KeyRole::Operation)?))
}

fn ops_preparation_error(response: &Value) -> String {
    match (response["code"].as_str(), response["reason"].as_str()) {
        (Some("windows-community-authority-busy"), _) => "Windows 권한 서비스가 사용 중이어서 등록 요청을 보내지 못했습니다. 잠시 뒤 다시 시도하세요.",
        (Some("windows-community-authority-unavailable"), _) => "서명된 Windows OPS 서비스와 연결하지 못했습니다. 설치본과 권한 서비스 상태를 확인하세요.",
        (Some("windows-community-authority-outcome-unknown"), _) => "Windows OPS 등록 준비 결과를 받지 못했습니다. 같은 Windows 계정에서 「OPS 등록 요청」을 다시 누르면 권한 서비스가 기존 준비 기록을 확인합니다.",
        (Some("windows-ops-preparation-refused"), Some("console-required")) => "Windows 권한 서비스가 이 화면의 잠금 해제를 아직 확인하지 못했습니다. 이 PC에서 Win+L로 한 번 잠갔다가 다시 로그인한 뒤 「OPS 등록 요청」을 누르세요. (업데이트·서비스 재시작 직후에 한 번 필요합니다)",
        (Some("windows-ops-preparation-refused"), Some("account-unverified")) => "Windows 권한 서비스가 요청한 계정을 확인하지 못했습니다. Viewer를 사용하는 Windows 계정을 확인하세요.",
        (Some("windows-ops-preparation-refused"), Some("profile-mismatch")) => "설치된 Windows 권한 서비스와 앱의 커뮤니티 설정이 다릅니다. 권한 서비스와 앱이 들어 있는 같은 설치본으로 다시 설치하세요.",
        (Some("windows-ops-preparation-refused"), Some("binding-mismatch")) => "기존 OPS 등록 준비 기록과 현재 계정 또는 기기 정보가 일치하지 않습니다. 기존 등록을 확인하세요.",
        (Some("windows-ops-preparation-refused"), Some("store-unavailable")) => "Windows 권한 서비스가 보호된 OPS 등록 기록을 읽거나 저장하지 못했습니다.",
        (Some("windows-ops-preparation-refused"), Some("key-already-present")) => "이 커뮤니티의 TPM 키가 이미 있습니다. 기존 OPS 등록을 확인하세요.",
        (Some("windows-ops-preparation-refused"), Some("provider-policy")) => "Windows TPM 공급자가 OPS 키 보호에 필요한 기능을 제공하지 않았습니다.",
        (Some("windows-ops-preparation-refused"), Some("tpm")) => {
            if let Some(status) = response["nativeStatus"].as_u64().and_then(|value| u32::try_from(value).ok()) {
                return format!("Windows 권한 서비스가 OPS TPM 키를 준비하지 못했습니다. (0x{status:08X})");
            }
            "Windows 권한 서비스가 OPS TPM 키를 준비하지 못했습니다."
        }
        _ => "Windows 권한 서비스가 이 PC의 OPS 등록 준비를 거절했습니다.",
    }.to_owned()
}

/// Windows Hello opens the local preparation path, then the host requests issuer approval.
#[tauri::command]
pub(crate) async fn windows_viewer_request_ops(window: tauri::Window, name: String) -> Result<Value, String> {
    home_only(&window)?;
    let authority = authority().ok_or(NOT_CONFIGURED)?;
    let (app, handle) = (window.app_handle().clone(), hwnd(&window));
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = registration();
        let mut state = load_for_write(&app, &authority)?;
        if state.plan.as_ref().is_some_and(|plan| plan.component.is_none())
            && (state.in_flight.is_some() || state.prepared.is_some())
        {
            return Err("진행 중인 화면 보기 등록 상태를 먼저 새로고침하세요.".into());
        }
        let name = state.plan.as_ref().map_or_else(|| name.trim().to_owned(), |plan| plan.name.clone());
        if !community::value::is_name(&name) {
            return Err("기기 이름을 확인하세요(1~64자, 앞뒤 공백 없이).".into());
        }
        // The sidecar's portal.json, read in place from the folder this app hands the bundled sidecar as APP_DATA_DIR
        // (`crate::legacy_app_data_dir`), not from this app's bundle-id folder. Never copied: a second copy could name
        // another device ID (COMMUNITY_COMPONENT_IDENTITY_MISMATCH).
        let portal = crate::legacy_app_data_dir().map_err(|_| "이 PC의 AgentsToZ 기기 정보를 읽지 못했습니다.")?.join("portal.json");
        let portal = std::fs::File::open(portal).map_err(|_| "이 PC의 AgentsToZ 기기 정보를 읽지 못했습니다.")?;
        let agent_device_id = enrollment::portal_agent_device_id(portal).map_err(|e| match e {
            enrollment::PortalDeviceIdError::Unreadable(_) => "이 PC의 AgentsToZ 기기 정보를 읽지 못했습니다.",
            enrollment::PortalDeviceIdError::Unconfirmed => "이 PC의 AgentsToZ 기기 정보를 확인할 수 없습니다.",
        })?;
        hello::require(handle, "AgentsToZ: 이 PC의 OPS 등록을 요청합니다").map_err(|e| describe(&e))?;
        let (host, owner, operation) = open_registration_keys(&authority, &state)?;
        let viewer_plan = AccessPlan::desktop(
            &authority.profile_id, &state.device_id, &name,
            &host.public_key(), &owner.public_key(), &operation.public_key(), VIEWER_CAPABILITIES,
        ).map_err(|e| describe(&e))?;
        if state.plan.as_ref().is_some_and(|plan| plan.host_key != viewer_plan.host_key
            || plan.biometric_key != viewer_plan.biometric_key || plan.operation_key != viewer_plan.operation_key)
        {
            return Err(KEYS_DIFFER.into());
        }
        // A retry must use the same viewer device ID, including on a fresh installation.
        save(&app, &state).map_err(|e| describe(&e))?;
        let response = crate::windows_authority_client::prepare_local_ops_enrollment(&authority.profile_id, &state.device_id, &agent_device_id)
            .map_err(|_| "서명된 Windows OPS 서비스를 확인하지 못했습니다.")?;
        let control_key = community::value::object(&response, &["success", "controlKey"])
            .ok()
            .filter(|fields| fields["success"] == true)
            .and_then(|fields| fields["controlKey"].as_str())
            .ok_or_else(|| ops_preparation_error(&response))?;
        let plan = state.plan.as_ref().cloned().unwrap_or(viewer_plan)
            .with_ops(control_key, &agent_device_id).map_err(|e| describe(&e))?;
        let post = |envelope: &community::access::Envelope, id: &str| community::net::post(&authority, envelope, id);
        let mut store = |s: &EnrollmentState| save(&app, s);
        match enrollment::request(&mut state, &mut store, &authority, &host, plan, &post, community::net::now_ms()) {
            Ok(progress) => Ok(state_view(&state, Some(&progress), None)),
            Err(e) => Ok(state_view(&state, None, Some(describe(&e)))),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

fn validates_active_ops(value: &Value, state: &EnrollmentState) -> bool {
    let (Some(plan), Some(enrolled)) = (&state.plan, &state.enrolled) else { return false };
    let Some(component) = &plan.component else { return false };
    value["success"] == true && value["halted"] == false && value["configured"] == true
        && value["storeAvailable"] == true
        && value["communityProtocolVersion"] == 3
        && value["binding"]["communityId"] == enrolled.community_id
        && value["binding"]["enrollmentId"] == enrolled.enrollment_id
        && value["binding"]["profileId"] == plan.profile_id
        && value["binding"]["deviceId"] == plan.device_id
        && value["binding"]["agentDeviceId"] == component.agent_device_id
        && value["binding"]["controlKey"] == component.control_key
        && value["binding"]["localOff"] == false
        && value["binding"]["capabilities"].as_array()
            .is_some_and(|capabilities| capabilities.iter().any(|value| value == "agent.communicate"))
}

fn has_local_ops_activation(state: &EnrollmentState) -> bool {
    crate::windows_authority_client::local_ops_context()
        .is_ok_and(|value| validates_active_ops(&value, state))
}

/// An explicit local activation of the issuer's exact, still-current approval.
#[tauri::command]
pub(crate) async fn windows_viewer_activate_ops(window: tauri::Window) -> Result<Value, String> {
    home_only(&window)?;
    let authority = authority().ok_or(NOT_CONFIGURED)?;
    let (app, handle) = (window.app_handle().clone(), hwnd(&window));
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = registration();
        // A version 2–4 journal holds no OPS approval: it is refused below without being written.
        let (mut state, may_save) = load_for_viewing(&app, &authority)?;
        let view = state_view_with_local_ops(&state, None, None);
        if view["opsActivated"] == true {
            return Ok(view);
        }
        if !state.ops_approval_recorded() {
            return Err("OPS 등록을 승인받은 뒤 새로고침하세요.".into());
        }
        hello::require(handle, "AgentsToZ: 이 PC의 OPS 수신을 활성화합니다").map_err(|e| describe(&e))?;
        let now = community::net::now_ms();
        if !matches!(state.current_component_grant(&authority, now), Ok(Some(_))) {
            let host = TpmKey::open(KeyRole::Host, &authority.profile_id).map_err(|e| describe(&e))?;
            let post = |envelope: &community::access::Envelope, id: &str| community::net::post(&authority, envelope, id);
            let mut store = |s: &EnrollmentState| if may_save { save(&app, s) } else { Ok(()) };
            enrollment::refresh(&mut state, &mut store, &authority, &host, &post, now).map_err(|e| describe(&e))?;
        }
        let plan = state.plan.as_ref().ok_or("OPS 등록 요청을 찾지 못했습니다.")?;
        let grant = state.current_component_grant(&authority, community::net::now_ms())
            .map_err(|e| describe(&e))?.ok_or("승인된 OPS 등록을 다시 확인하세요.")?;
        let response = crate::windows_authority_client::install_local_ops_grant(plan.to_value(), grant.to_value())
            .map_err(|_| "서명된 Windows OPS 서비스를 확인하지 못했습니다.")?;
        let installed = response["success"] == true && response["installed"] == true;
        // The old enrollment pipe closes after the activation exchange. Confirm the new account-bound pipe.
        for delay_ms in [0, 80, 160] {
            if delay_ms != 0 {
                std::thread::sleep(Duration::from_millis(delay_ms));
            }
            if has_local_ops_activation(&state) {
                let mut view = state_view(&state, None, None);
                view["opsActivated"] = json!(true);
                return Ok(view);
            }
        }
        if installed {
            return Err("OPS 승인 기록을 저장했습니다. 서비스 상태를 다시 확인하세요.".into());
        }
        Err("OPS 수신 활성화를 확인하지 못했습니다. 같은 Windows 계정에서 다시 확인하세요.".into())
    }).await.map_err(|e| e.to_string())?
}

// MARK: Windows

fn focus(window: &tauri::WebviewWindow) {
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

/// 「다른 Mac 화면 보기」: the registration window. Takes nothing and starts nothing.
pub(crate) fn open_home(app: &tauri::AppHandle) -> Result<bool, String> {
    if !configured() {
        return Err(NOT_CONFIGURED.into());
    }
    if let Some(existing) = app.get_webview_window(HOME_LABEL) {
        focus(&existing);
        return Ok(true);
    }
    tauri::WebviewWindowBuilder::new(app, HOME_LABEL, tauri::WebviewUrl::App("index.html?screen-viewer=home".into()))
        .title("Mac 화면 보기")
        .inner_size(520.0, 560.0)
        .min_inner_size(420.0, 420.0)
        .resizable(true)
        .focused(true)
        .build()
        .map(|_| true)
        .map_err(|e| format!("화면 보기 창을 열지 못했습니다: {e}"))
}

pub(crate) fn any_window_open(app: &tauri::AppHandle) -> bool {
    app.webview_windows().keys().any(|label| label == HOME_LABEL || label.starts_with(SESSION_PREFIX))
}

/// A lowercase UUID, as the community writes device ids (same rule as `viewer_target::device_id`).
fn device_id(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => *byte == b'-',
            _ => byte.is_ascii_digit() || (b'a'..=b'f').contains(byte),
        })
}

fn session_label(device: &str) -> String {
    format!("{SESSION_PREFIX}{device}")
}

/// The session window's own label, or a refusal for every other window.
fn session_window(window: &tauri::Window) -> Result<String, String> {
    let label = window.label();
    match label.strip_prefix(SESSION_PREFIX) {
        Some(device) if device_id(device) => Ok(label.to_owned()),
        _ => Err("Mac 화면 창에서만 쓸 수 있습니다.".into()),
    }
}

// MARK: Sessions

#[derive(Default)]
struct Entry {
    session: Option<Session>,
    channel: Option<Channel<InvokeResponseBody>>,
    state: Option<Value>,
    ended: Option<Value>,
    titled: bool,
}

static SESSIONS: LazyLock<Mutex<HashMap<String, Entry>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn sessions() -> MutexGuard<'static, HashMap<String, Entry>> {
    SESSIONS.lock().unwrap_or_else(|e| e.into_inner())
}

fn session(label: &str) -> Option<Session> {
    sessions().get(label).and_then(|e| e.session.clone())
}

/// `[1][keyframe][timestamp u64][description length u16][avcC][AVCC NAL units]` for the window's VideoDecoder.
pub(crate) fn video_message(frame: &VideoFrame) -> Vec<u8> {
    let description = frame.avc_configuration().unwrap_or_default();
    let mut out = Vec::with_capacity(12 + description.len() + frame.data.len());
    out.push(1);
    out.push(frame.is_keyframe as u8);
    out.extend_from_slice(&frame.timestamp.to_be_bytes());
    out.extend_from_slice(&(description.len() as u16).to_be_bytes());
    out.extend_from_slice(&description);
    out.extend_from_slice(&frame.data);
    out
}

/// `[2][JSON]`: state and the final ending.
fn json_message(value: &Value) -> Vec<u8> {
    let mut out = vec![2];
    out.extend(serde_json::to_vec(value).unwrap_or_default());
    out
}

fn ended_value(why: &Ended) -> Value {
    json!({"type": "ended", "code": why.code(), "message": why.message()})
}

fn sink(app: tauri::AppHandle, label: String) -> Box<dyn Fn(Event) + Send + Sync> {
    Box::new(move |event| {
        let (channel, message, title) = {
            let mut all = sessions();
            let Some(entry) = all.get_mut(&label) else { return };
            let (message, title) = match &event {
                Event::Video(frame) => (video_message(frame), None),
                Event::State(view) => {
                    let value = json!({"type": "state", "state": view.to_value()});
                    entry.state = Some(value.clone());
                    let title = (!entry.titled && !view.receiver_name.is_empty()).then(|| format!("{} 화면", view.receiver_name));
                    entry.titled |= title.is_some();
                    (json_message(&value), title)
                }
                Event::Ended(why) => {
                    let value = ended_value(why);
                    entry.ended = Some(value.clone());
                    (json_message(&value), None)
                }
            };
            (entry.channel.clone(), message, title)
        };
        if let Some(title) = title {
            if let Some(window) = app.get_webview_window(&label) {
                let _ = window.set_title(&title);
            }
        }
        if let Some(channel) = channel {
            let _ = channel.send(InvokeResponseBody::Raw(message));
        }
    })
}

fn on_session_window_event(label: String) -> impl Fn(&tauri::WindowEvent) + Send + Sync + 'static {
    move |event| match event {
        tauri::WindowEvent::Focused(false) => {
            if let Some(s) = session(&label) {
                s.release_held();
            }
        }
        tauri::WindowEvent::CloseRequested { .. } => {
            if let Some(s) = session(&label) {
                s.end(Ended::WindowClosed);
            }
        }
        tauri::WindowEvent::Destroyed => {
            let entry = sessions().remove(&label);
            if let Some(s) = entry.and_then(|e| e.session) {
                s.end(Ended::WindowClosed);
            }
        }
        _ => {}
    }
}

static OPENING: Mutex<()> = Mutex::new(());

/// 「화면 보기」 on a Mac row (the caller window and the id were already checked by `open_viewer_for_mac`): Windows Hello,
/// then one session window for that Mac. A window already open for it comes forward instead.
pub(crate) async fn open_for_mac(window: tauri::Window, device: String) -> Result<bool, String> {
    let authority = authority().ok_or(NOT_CONFIGURED)?;
    let app = window.app_handle().clone();
    let label = session_label(&device);
    if let Some(existing) = app.get_webview_window(&label) {
        focus(&existing);
        return Ok(true);
    }
    let handle = hwnd(&window);
    tauri::async_runtime::spawn_blocking(move || {
        let _opening = OPENING.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = app.get_webview_window(&label) {
            focus(&existing);
            return Ok(true);
        }
        let enrolled = {
            let _guard = registration();
            load_for_viewing(&app, &authority)?.0.enrolled
        };
        let Some(enrolled) = enrolled else {
            let _ = open_home(&app);
            return Err(NOT_REGISTERED.into());
        };
        hello::require(handle, HELLO_MESSAGE).map_err(|e| describe(&e))?;
        let operation = TpmKey::open(KeyRole::Operation, &authority.profile_id).map_err(|e| describe(&e))?;
        let url = format!("index.html?screen-viewer=session&device={device}");
        let viewer = tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::App(url.into()))
            .title("Mac 화면")
            .inner_size(1280.0, 800.0)
            .min_inner_size(480.0, 320.0)
            .resizable(true)
            .focused(true)
            .build()
            .map_err(|e| format!("Mac 화면 창을 열지 못했습니다: {e}"))?;
        sessions().insert(label.clone(), Entry::default());
        let services = Arc::new(Network { authority, signer: SharedSigner(Arc::new(Mutex::new(operation))) });
        let started = Session::start(services, &enrolled.enrollment_id, &enrolled.community_id, &device, Timings::default(), sink(app.clone(), label.clone()));
        match sessions().get_mut(&label) {
            Some(entry) => entry.session = Some(started.clone()),
            None => started.end(Ended::WindowClosed), // closed while starting
        }
        viewer.on_window_event(on_session_window_event(label));
        guard::start(app);
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The window's picture and state stream. Attaching again (a reload) replaces the old stream and asks for a keyframe.
#[tauri::command]
pub(crate) fn screen_viewer_attach(window: tauri::Window, channel: Channel<InvokeResponseBody>) -> Result<(), String> {
    let label = session_window(&window)?;
    let (session, replay) = {
        let mut all = sessions();
        let entry = all.get_mut(&label).ok_or("이 창의 화면 보기는 끝났습니다.")?;
        entry.channel = Some(channel.clone());
        (entry.session.clone(), [entry.state.clone(), entry.ended.clone()])
    };
    for value in replay.into_iter().flatten() {
        let _ = channel.send(InvokeResponseBody::Raw(json_message(&value)));
    }
    if let Some(session) = session {
        session.control(ViewerControl::Keyframe);
    }
    Ok(())
}

/// What the page sends for one input event. Every value is checked again by the input codec before it is sent.
#[derive(Deserialize, Debug, Clone)]
#[serde(tag = "t", rename_all = "kebab-case", deny_unknown_fields)]
pub(crate) enum InputDto {
    Move { x: f64, y: f64 },
    Button { button: u8, down: bool },
    Scroll { dx: f64, dy: f64 },
    Key { code: u16, down: bool, modifiers: u8 },
}

pub(crate) fn input_event(dto: &InputDto) -> Option<InputEvent> {
    let event = match *dto {
        InputDto::Move { x, y } => InputEvent::PointerMove { x, y },
        InputDto::Button { button, down } => InputEvent::Button { button: MouseButton::from_byte(button)?, down },
        InputDto::Scroll { dx, dy } => InputEvent::Scroll { dx, dy },
        InputDto::Key { code, down, modifiers } => InputEvent::Key { code, down, modifiers },
    };
    // The same strict reading the Mac applies; anything it would refuse is never sent.
    (InputEvent::decode(&event.encode(), community::COMMUNITY_VERSION).ok()? == event).then_some(event)
}

const MAX_EVENTS: usize = 64;

/// Input from the session window. Sent only while the session may control the Mac; returns whether it was taken.
#[tauri::command]
pub(crate) fn screen_viewer_input(window: tauri::Window, events: Vec<InputDto>) -> Result<bool, String> {
    let label = session_window(&window)?;
    if events.is_empty() || events.len() > MAX_EVENTS {
        return Err("입력 묶음 크기가 맞지 않습니다.".into());
    }
    let events: Vec<InputEvent> = events.iter().map(input_event).collect::<Option<_>>().ok_or("입력 값이 맞지 않습니다.")?;
    Ok(session(&label).is_some_and(|s| s.input(events)))
}

#[derive(Deserialize, Debug, Clone, Copy)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub(crate) enum ControlDto {
    Keyframe,
    NextDisplay,
    SelectDisplay { index: u8 },
    Keyboard { action: KeyboardDto },
}

#[derive(Deserialize, Debug, Clone, Copy)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum KeyboardDto {
    Latin,
    Korean,
    CapsOff,
    CapsOn,
}

pub(crate) fn viewer_control(dto: ControlDto) -> Option<ViewerControl> {
    Some(match dto {
        ControlDto::Keyframe => ViewerControl::Keyframe,
        ControlDto::NextDisplay => ViewerControl::NextDisplay,
        ControlDto::SelectDisplay { index } if index < community::screen::MAX_DISPLAYS => ViewerControl::SelectDisplay(index),
        ControlDto::SelectDisplay { .. } => return None,
        ControlDto::Keyboard { action } => ViewerControl::Keyboard(match action {
            KeyboardDto::Latin => KeyboardAction::Latin,
            KeyboardDto::Korean => KeyboardAction::Korean,
            KeyboardDto::CapsOff => KeyboardAction::CapsOff,
            KeyboardDto::CapsOn => KeyboardAction::CapsOn,
        }),
    })
}

#[tauri::command]
pub(crate) fn screen_viewer_control(window: tauri::Window, control: ControlDto) -> Result<bool, String> {
    let label = session_window(&window)?;
    let control = viewer_control(control).ok_or("화면 번호가 맞지 않습니다.")?;
    Ok(session(&label).is_some_and(|s| s.control(control)))
}

/// 「끝내기」 in the session window. The window stays to show why it ended.
#[tauri::command]
pub(crate) fn screen_viewer_end(window: tauri::Window) -> Result<(), String> {
    let label = session_window(&window)?;
    if let Some(s) = session(&label) {
        s.end(Ended::ByViewer);
    }
    Ok(())
}

// MARK: Guard

/// Ends every session when this PC locks, sleeps or switches user. Polled once a second while a session exists.
mod guard {
    use super::*;
    use windows_sys::Win32::System::RemoteDesktop::{ProcessIdToSessionId, WTSGetActiveConsoleSessionId};
    use windows_sys::Win32::System::StationsAndDesktops::{CloseDesktop, OpenInputDesktop, DESKTOP_SWITCHDESKTOP};
    use windows_sys::Win32::System::SystemInformation::GetTickCount64;
    use windows_sys::Win32::System::Threading::GetCurrentProcessId;
    use windows_sys::Win32::System::WindowsProgramming::QueryUnbiasedInterruptTime;

    static RUNNING: AtomicBool = AtomicBool::new(false);

    /// Wall time that passed without the interrupt clock moving: the PC was asleep or hibernating.
    pub(crate) fn slept(tick_ms: u64, unbiased_100ns: u64) -> bool {
        tick_ms.saturating_sub(unbiased_100ns / 10_000) > 3_000
    }

    fn clocks() -> (u64, u64) {
        let mut unbiased = 0u64;
        unsafe { QueryUnbiasedInterruptTime(&mut unbiased) };
        (unsafe { GetTickCount64() }, unbiased)
    }

    /// The secure desktop (lock screen, UAC) cannot be opened from the user's session.
    fn locked() -> bool {
        let desktop = unsafe { OpenInputDesktop(0, 0, DESKTOP_SWITCHDESKTOP) };
        if desktop.is_null() {
            return true;
        }
        unsafe { CloseDesktop(desktop) };
        false
    }

    fn own_session() -> Option<u32> {
        let mut id = 0u32;
        (unsafe { ProcessIdToSessionId(GetCurrentProcessId(), &mut id) } != 0).then_some(id)
    }

    pub(crate) fn start(app: tauri::AppHandle) {
        if RUNNING.swap(true, Ordering::SeqCst) {
            return;
        }
        let spawned = std::thread::Builder::new().name("agentstoz-viewer-guard".into()).spawn(move || {
            let own = own_session();
            // Only a session that was the console one at start can be switched away from (a remote desktop stays usable).
            let watch_console = own.is_some() && own == Some(unsafe { WTSGetActiveConsoleSessionId() });
            let (mut tick, mut unbiased) = clocks();
            loop {
                std::thread::sleep(Duration::from_secs(1));
                let live: Vec<Session> = sessions().values().filter_map(|e| e.session.clone()).filter(|s| !s.is_ended()).collect();
                let (now_tick, now_unbiased) = clocks();
                let why = if slept(now_tick.saturating_sub(tick), now_unbiased.saturating_sub(unbiased)) {
                    Some(Ended::Asleep)
                } else if watch_console && own != Some(unsafe { WTSGetActiveConsoleSessionId() }) {
                    Some(Ended::UserSwitched)
                } else if locked() {
                    Some(Ended::Locked)
                } else {
                    None
                };
                (tick, unbiased) = (now_tick, now_unbiased);
                if let Some(why) = why {
                    for s in &live {
                        s.end(why.clone());
                    }
                }
                if !any_window_open(&app) && sessions().is_empty() {
                    RUNNING.store(false, Ordering::SeqCst);
                    return;
                }
            }
        });
        if spawned.is_err() {
            RUNNING.store(false, Ordering::SeqCst);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ops_registration_reports_a_busy_service_and_an_unknown_outcome_differently() {
        let busy = ops_preparation_error(&json!({"code":"windows-community-authority-busy"}));
        let unknown = ops_preparation_error(&json!({"code":"windows-community-authority-outcome-unknown"}));
        assert!(busy.contains("보내지 못했습니다"));
        assert!(unknown.contains("같은 Windows 계정에서 「OPS 등록 요청」"));
        let profile_mismatch = ops_preparation_error(&json!({
            "code":"windows-ops-preparation-refused","reason":"profile-mismatch"
        }));
        let binding_mismatch = ops_preparation_error(&json!({
            "code":"windows-ops-preparation-refused","reason":"binding-mismatch"
        }));
        assert!(profile_mismatch.contains("커뮤니티 설정이 다릅니다"));
        assert!(binding_mismatch.contains("기존 OPS 등록 준비 기록"));
        let tpm = ops_preparation_error(&json!({
            "code":"windows-ops-preparation-refused","reason":"tpm","nativeStatus":0x80090030u32
        }));
        assert!(tpm.contains("0x80090030"));
        let untrusted = ops_preparation_error(&json!({
            "code":"windows-ops-preparation-refused","reason":"tpm","nativeStatus":"untrusted"
        }));
        assert!(!untrusted.contains("untrusted"));
    }

    #[test]
    fn the_build_config_takes_exactly_the_three_public_fields() {
        let fixture: Value = serde_json::from_str(include_str!("../screen-community/tests/fixtures/access-v2-fixture.json")).unwrap();
        let (issuer, profile) = (fixture["keys"]["issuer"].as_str().unwrap(), fixture["ids"]["profile"].as_str().unwrap());
        let good = format!(r#"{{"origin":"https://agentstoz-screen-community.agentstoz-screen-community.workers.dev","issuerPublicKey":"{issuer}","profileId":"{profile}"}}"#);
        assert_eq!(parse_config(&good).unwrap().profile_id, profile);
        assert!(parse_config(&good.replace("\"profileId\"", "\"extra\":1,\"profileId\"")).is_none());
        assert!(parse_config(&good.replace("workers.dev", "example.com")).is_none());
        assert!(parse_config("{}").is_none());
    }

    #[test]
    fn only_a_session_window_label_reaches_a_session() {
        assert!(device_id("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"));
        for bad in ["EEEEEEEE-eeee-4eee-8eee-eeeeeeeeeeee", "", "../x", "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee"] {
            assert!(!device_id(bad), "{bad}");
        }
        assert_eq!(session_label("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"), "screen-viewer-eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");
        assert!(HOME_LABEL.strip_prefix(SESSION_PREFIX).is_none(), "the registration window is not a session window");
    }

    #[test]
    fn page_input_is_read_as_strictly_as_the_mac_reads_it() {
        let read = |text: &str| serde_json::from_str::<InputDto>(text).ok().and_then(|d| input_event(&d));
        assert_eq!(read(r#"{"t":"key","code":0,"down":true,"modifiers":8}"#), Some(InputEvent::Key { code: 0, down: true, modifiers: 8 }));
        assert_eq!(read(r#"{"t":"move","x":0.25,"y":1}"#), Some(InputEvent::PointerMove { x: 0.25, y: 1.0 }));
        assert_eq!(read(r#"{"t":"button","button":1,"down":false}"#), Some(InputEvent::Button { button: MouseButton::Right, down: false }));
        for bad in [
            r#"{"t":"key","code":128,"down":true,"modifiers":0}"#,
            r#"{"t":"key","code":0,"down":true,"modifiers":64}"#,
            r#"{"t":"move","x":1.5,"y":0}"#,
            r#"{"t":"button","button":3,"down":true}"#,
            r#"{"t":"scroll","dx":0,"dy":5000}"#,
            r#"{"t":"text","text":"x"}"#,
            r#"{"t":"key","code":0,"down":true,"modifiers":0,"extra":1}"#,
        ] {
            assert_eq!(read(bad), None, "{bad}");
        }
        let control = |text: &str| serde_json::from_str::<ControlDto>(text).ok().and_then(viewer_control);
        assert_eq!(control(r#"{"kind":"keyboard","action":"korean"}"#), Some(ViewerControl::Keyboard(KeyboardAction::Korean)));
        assert_eq!(control(r#"{"kind":"select-display","index":16}"#), None);
        assert_eq!(control(r#"{"kind":"turn-off"}"#), None, "the page cannot turn the Mac off");
    }

    #[test]
    fn a_video_message_carries_the_decoder_description_on_keyframes() {
        let key = VideoFrame::new(true, 7, vec![vec![0x67, 0x64, 0x00, 0x1F], vec![0x68, 0xEE, 0x3C, 0x80]], vec![0, 0, 0, 1, 0x65]).unwrap();
        let message = video_message(&key);
        let description = key.avc_configuration().unwrap();
        assert_eq!(&message[..2], &[1, 1]);
        assert_eq!(u64::from_be_bytes(message[2..10].try_into().unwrap()), 7);
        assert_eq!(u16::from_be_bytes([message[10], message[11]]) as usize, description.len());
        assert_eq!(&message[12..12 + description.len()], description.as_slice());
        assert_eq!(&message[12 + description.len()..], key.data.as_slice());
        let delta = VideoFrame::new(false, 8, vec![], vec![0, 0, 0, 1, 0x41]).unwrap();
        assert_eq!(&video_message(&delta)[10..12], &[0, 0]);
    }

    #[test]
    fn a_clock_gap_reads_as_sleep() {
        assert!(!guard::slept(1_000, 10_000_000));
        assert!(!guard::slept(3_900, 10_000_000));
        assert!(guard::slept(10_000, 10_000_000));
    }
}
