//! 「Mac 연결」 on Windows: this PC as a community Screen receiver (docs/design/windows-screen-2026-11-08/DESIGN.md).
//!
//! Every way in is a button the person presses in the app window. Turning sharing on and handing input back need
//! Windows Hello first; turning off, pausing input and ending a session need nothing (stopping is always allowed).
//! There is no AI, MCP, HTTP or start-up path: sharing is off each time the app starts.

use serde::Serialize;

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostSessionStatus {
    pub controller_name: String,
    pub can_control: bool,
    pub mobile: bool,
    pub since: u64,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowsScreenHostStatus {
    /// Windows and this build both carry the receiver.
    pub supported: bool,
    /// This build knows the community service (a QA build, as on the Mac).
    pub configured: bool,
    /// A receiving enrollment exists for this PC.
    pub registered: bool,
    pub sharing: bool,
    /// off | preparing | no-watcher | ready | unavailable
    pub phase: String,
    pub code: Option<String>,
    pub watchers: usize,
    pub input_held: bool,
    pub session: Option<HostSessionStatus>,
    /// The build carries the screen-push relay (`AGENTSTOZ_SCREEN_PUSH_URL`): QR phones can watch this PC.
    pub push_configured: bool,
    /// Rule ②: a QR phone of this PC watches it now.
    pub phone_watching: bool,
    /// Why sharing went off by itself (a phone's 「화면 제어 전체 끄기」).
    pub notice: Option<String>,
    pub qr: Option<QrStatus>,
    pub phones: Vec<PhoneStatus>,
    pub phones_error: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QrStatus {
    /// The invitation the QR shows (`agentstoz-screen:…`). Only ever on this screen.
    pub text: String,
    pub expires_in_secs: u64,
    /// waiting | confirm
    pub phase: String,
    pub sas: Option<String>,
    pub device_name: Option<String>,
    pub device_model: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhoneStatus {
    pub id: String,
    pub name: String,
    pub model: String,
    pub registered_at: u64,
    pub expires_at: u64,
}

#[cfg(windows)]
mod imp {
    use super::*;
    use agentstoz_screen_community::access::{AccessError, Authority, Signer};
    use agentstoz_screen_community::appattest::Verifier;
    use agentstoz_screen_community::net::{now_ms, RelayConnection};
    use agentstoz_screen_community::phone::local_host_name;
    use agentstoz_screen_community::phone_watch::{display_name, PhoneWatch};
    use agentstoz_screen_community::phones::{Phone, Registry};
    use agentstoz_screen_community::push::{self, Client, Https};
    use agentstoz_screen_community::qr::{QrHost, QrPhase};
    use agentstoz_screen_community::receiver::{Enrollment, Http, Locked, Phase, Receiver, RelayOpener, Service, Store};
    use agentstoz_screen_community::tpm::{hello, KeyRole, TpmKey};
    use agentstoz_screen_community::win::{mdns, WindowsPlatform};
    use std::sync::{Arc, Mutex, OnceLock};

    /// The screen-push relay, fixed at build time exactly as the Mac's `--screen-push-url` (build-win.ts). A build
    /// without one has no QR phones: nothing at run time chooses a relay.
    fn push_url() -> Option<String> {
        push::endpoint(option_env!("AGENTSTOZ_SCREEN_PUSH_URL"))
    }

    type HostSigner = Arc<dyn Signer + Send + Sync>;

    /// This PC's TPM host key (`AgentsToZ.ScreenCommunity.{profileId}.host.v1`): the receiver's identity, the QR's
    /// fingerprint and the key that seals the phone list. Its private part never leaves the TPM.
    fn host_signer(authority: &Authority) -> Result<HostSigner, String> {
        static SIGNER: OnceLock<Mutex<Option<HostSigner>>> = OnceLock::new();
        let mut cached = SIGNER.get_or_init(|| Mutex::new(None)).lock().unwrap_or_else(|e| e.into_inner());
        if let Some(s) = cached.as_ref() {
            return Ok(s.clone());
        }
        let key = TpmKey::open(KeyRole::Host, &authority.profile_id).map_err(text)?;
        let signer: HostSigner = Arc::new(Locked(Mutex::new(key)));
        *cached = Some(signer.clone());
        Ok(signer)
    }

    fn phones_path() -> Option<std::path::PathBuf> {
        folder().map(|f| f.join("phones.json"))
    }

    /// The registered phones. Without a file yet nothing is opened (and no key is created) until a phone is added.
    fn registry(create: bool) -> Result<Option<Arc<Registry>>, String> {
        static REGISTRY: OnceLock<Mutex<Option<Arc<Registry>>>> = OnceLock::new();
        let mut cached = REGISTRY.get_or_init(|| Mutex::new(None)).lock().unwrap_or_else(|e| e.into_inner());
        if let Some(r) = cached.as_ref() {
            return Ok(Some(r.clone()));
        }
        let path = phones_path().ok_or("APPDATA를 찾을 수 없습니다.")?;
        if !create && !path.exists() {
            return Ok(None);
        }
        let authority = authority().ok_or("이 빌드에는 커뮤니티 화면 서비스가 설정되어 있지 않습니다.")?;
        let opened = Registry::open(Some(path), host_signer(&authority)?).map_err(|_| "등록된 기기 목록을 읽지 못했습니다. 다른 프로그램이 바꾼 목록은 믿지 않습니다.".to_string())?;
        let opened = Arc::new(opened);
        *cached = Some(opened.clone());
        Ok(Some(opened))
    }

    fn qr() -> &'static Mutex<Option<QrHost>> {
        static QR: OnceLock<Mutex<Option<QrHost>>> = OnceLock::new();
        QR.get_or_init(|| Mutex::new(None))
    }

    fn computer_name() -> String {
        std::env::var("COMPUTERNAME").unwrap_or_else(|_| "Windows PC".into())
    }

    /// The same build-time source as the Windows Viewer: `AGENTSTOZ_COMMUNITY_CONFIG` holds exactly the public triple
    /// `{"origin","issuerPublicKey","profileId"}` (scripts/communityBuildConfig.ts). A build without it stays closed;
    /// nothing at run time selects trust.
    fn authority() -> Option<Authority> {
        let v: serde_json::Value = serde_json::from_str(option_env!("AGENTSTOZ_COMMUNITY_CONFIG")?).ok()?;
        let o = v.as_object().filter(|o| o.len() == 3)?;
        Authority::new(o.get("origin")?.as_str()?, o.get("issuerPublicKey")?.as_str()?, o.get("profileId")?.as_str()?).ok()
    }

    fn folder() -> Option<std::path::PathBuf> {
        std::env::var_os("APPDATA").map(|d| std::path::PathBuf::from(d).join("com.portmanager.portmanager").join("screen-community"))
    }

    /// `receiver-enrollment.json` `{"version":1,"communityId","enrollmentId"}`, written by the registration flow
    /// once an administrator approved this PC as a receiving desktop.
    fn enrollment() -> Option<Enrollment> {
        let bytes = std::fs::read(folder()?.join("receiver-enrollment.json")).ok()?;
        let v: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
        let (c, e) = (v["communityId"].as_str()?, v["enrollmentId"].as_str()?);
        (v["version"] == 1 && agentstoz_screen_community::value::is_id(c) && agentstoz_screen_community::value::is_id(e))
            .then(|| Enrollment { community_id: c.into(), enrollment_id: e.into() })
    }

    fn service() -> &'static Mutex<Option<Service>> {
        static SERVICE: OnceLock<Mutex<Option<Service>>> = OnceLock::new();
        SERVICE.get_or_init(|| Mutex::new(None))
    }

    fn text(e: AccessError) -> String {
        match e {
            AccessError::Signer(c) if c == "HELLO_CANCELED" => "Windows Hello 확인을 취소했습니다.".into(),
            AccessError::Signer(c) | AccessError::Service(c) => c,
            other => format!("{other:?}"),
        }
    }

    pub fn status() -> WindowsScreenHostStatus {
        let guard = service().lock().unwrap_or_else(|e| e.into_inner());
        let mut out = WindowsScreenHostStatus {
            supported: true,
            configured: authority().is_some(),
            registered: enrollment().is_some(),
            phase: "off".into(),
            push_configured: push_url().is_some(),
            ..Default::default()
        };
        match registry(false) {
            Ok(Some(r)) => {
                let now = now_ms();
                out.phones = r
                    .list()
                    .into_iter()
                    .filter(|p| !p.is_expired(now))
                    .map(|p| PhoneStatus { id: p.id_hex(), name: p.name.clone(), model: p.model.clone(), registered_at: p.registered_at, expires_at: p.expires_at() })
                    .collect();
            }
            Ok(None) => {}
            Err(e) => out.phones_error = Some(e),
        }
        if let Some(s) = guard.as_ref() {
            let st = s.status();
            out.sharing = st.phase != Phase::Off;
            out.watchers = st.watchers;
            out.input_held = st.input_held;
            out.phone_watching = st.phone_watching;
            out.notice = st.notice.clone();
            out.phase = match &st.phase {
                Phase::Off => "off",
                Phase::Preparing => "preparing",
                Phase::NoWatcher => "no-watcher",
                Phase::Ready => "ready",
                Phase::Unavailable(_) => "unavailable",
            }
            .into();
            if let Phase::Unavailable(c) = st.phase {
                out.code = Some(c);
            }
            out.session = st.session.map(|a| HostSessionStatus { controller_name: a.controller_name, can_control: a.can_control, mobile: a.mobile, since: a.since });
        }
        drop(guard);
        let mut window = qr().lock().unwrap_or_else(|e| e.into_inner());
        // A session or sharing going off closes the QR, as on the Mac.
        if !out.sharing || out.session.is_some() {
            window.take();
        }
        out.qr = window.as_ref().and_then(|q| match q.phase() {
            QrPhase::Waiting => Some(QrStatus { text: q.text.clone(), expires_in_secs: q.expires_in().as_secs(), phase: "waiting".into(), ..Default::default() }),
            QrPhase::Confirm { sas, device_name, device_model } => {
                Some(QrStatus { text: String::new(), expires_in_secs: 0, phase: "confirm".into(), sas: Some(sas), device_name: Some(device_name), device_model: Some(device_model) })
            }
            QrPhase::Closed => None,
        });
        if out.qr.is_none() {
            window.take();
        }
        out
    }

    /// 「iPhone·iPad 직접 등록 · QR…」: only while sharing is on with nothing connected (the Mac asks the same), and only
    /// in a build that has the push relay, since a QR phone exists to watch this PC.
    pub fn start_qr() -> Result<WindowsScreenHostStatus, String> {
        push_url().ok_or("이 빌드에는 휴대폰 알림 중계(screen-push)가 없어 휴대폰을 직접 등록할 수 없습니다.")?;
        let now = status();
        if !now.sharing || now.session.is_some() {
            return Err("원격 허용을 켠 상태에서, 연결된 기기가 없을 때 등록할 수 있습니다.".into());
        }
        let authority = authority().ok_or("이 빌드에는 커뮤니티 화면 서비스가 설정되어 있지 않습니다.")?;
        let signer = host_signer(&authority)?;
        registry(true)?;
        let fingerprint = agentstoz_screen_community::sha256(&signer.public_key());
        let computer = computer_name();
        let host = local_host_name(&computer);
        let address = mdns::private_ipv4().ok_or("이 PC의 사설 네트워크 주소를 찾지 못했습니다. 휴대폰과 같은 Wi-Fi에 연결하세요.")?;
        let announce_host = host.clone();
        let announce: agentstoz_screen_community::qr::Announce = Box::new(move |service, port| {
            mdns::Announcement::register(service, &announce_host, address, port).map(|a| Box::new(a) as Box<dyn Send>)
        });
        let window = QrHost::open(fingerprint, &display_name(&computer, "Windows PC"), &host, signer, Arc::new(Verifier::agentstoz()), announce)
            .map_err(|e| format!("QR을 열지 못했습니다 ({e})."))?;
        *qr().lock().unwrap_or_else(|e| e.into_inner()) = Some(window);
        Ok(status())
    }

    /// 「승인」 after the person compared the six digits: Windows Hello, save, then tell the phone.
    pub fn approve_qr(window: isize) -> Result<WindowsScreenHostStatus, String> {
        let waiting = matches!(qr().lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|q| q.phase()), Some(QrPhase::Confirm { .. }));
        if !waiting {
            return Err("승인할 등록 요청이 없습니다.".into());
        }
        hello::require(window, "AgentsToZ: 이 휴대폰을 이 PC의 감시 기기로 등록합니다").map_err(text)?;
        let request = qr().lock().unwrap_or_else(|e| e.into_inner()).take().and_then(|q| q.take_request()).ok_or("등록 요청이 시간이 지나 거절되었습니다.")?;
        let registry = registry(true)?.ok_or("등록된 기기 목록을 열지 못했습니다.")?;
        let authority = authority().ok_or("이 빌드에는 커뮤니티 화면 서비스가 설정되어 있지 않습니다.")?;
        let signer = host_signer(&authority)?;
        let a = &request.acceptance;
        let phone = Phone {
            public_key: a.record.device_key,
            name: a.record.device_name.clone(),
            model: a.record.device_model.clone(),
            attestation_key_id: a.attestation_key_id.clone(),
            registered_at: now_ms(),
            last_connected_at: None,
        };
        registry.add(phone.clone()).map_err(|_| "등록을 저장하지 못해 요청을 거절했습니다.".to_string())?;
        if request.approve(&*signer).is_err() {
            let _ = registry.remove(&phone.id());
            return Err("휴대폰에 승인을 전하지 못해 등록을 되돌렸습니다. 다시 시도하세요.".into());
        }
        if let Some(watch) = service().lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|s| s.phones()) {
            if let Some(message) = watch.registered_event(&phone, now_ms()) {
                watch.send(message);
            }
        }
        Ok(status())
    }

    /// 「거절」 or closing the QR: a waiting phone hears a refusal.
    pub fn cancel_qr() -> WindowsScreenHostStatus {
        if let Some(q) = qr().lock().unwrap_or_else(|e| e.into_inner()).take() {
            q.close();
        }
        status()
    }

    /// 「해지」 of one registered phone. Removing access needs no confirmation.
    pub fn revoke_phone(id: &str) -> Result<WindowsScreenHostStatus, String> {
        let registry = registry(false)?.ok_or("등록된 기기가 없습니다.")?;
        let Some(phone) = registry.list().into_iter().find(|p| p.id_hex() == id) else { return Ok(status()) };
        registry.remove(&phone.id()).map_err(|_| "해지를 저장하지 못했습니다. 다시 시도하세요.".to_string())?;
        Ok(status())
    }

    pub fn turn_on(window: isize) -> Result<WindowsScreenHostStatus, String> {
        let authority = authority().ok_or("이 빌드에는 커뮤니티 화면 서비스가 설정되어 있지 않습니다.")?;
        let enrollment = enrollment().ok_or("이 PC는 아직 받는 기기로 등록되지 않았습니다. 관리자가 등록을 승인해야 합니다.")?;
        {
            let mut current = service().lock().unwrap_or_else(|e| e.into_inner());
            match current.as_ref().map(|s| s.status().phase == Phase::Off) {
                // Turned off from a phone: the old service is over; this press starts a new one.
                Some(true) => drop(current.take()),
                Some(false) => {
                    drop(current);
                    return Ok(status());
                }
                None => {}
            }
        }
        hello::require(window, "AgentsToZ: 이 PC 화면을 원격으로 허용합니다").map_err(text)?;
        // Deliberately the Viewer's own host key (`AgentsToZ.ScreenCommunity.{profileId}.host.v1`): this PC has one
        // desktop enrollment, and the issuer binds its receiver requests and relay tickets to that enrollment's
        // hostPublicKey. A separate key would need a separate enrollment, which the directory does not allow per device.
        let signer = host_signer(&authority)?;
        // Rule ②: this PC's QR phones watch it too, only in a build with the push relay. The registry is opened even
        // while empty so a phone registered during this sharing is watched at once (its registration alone opens nothing).
        let phones = match push_url() {
            Some(url) => {
                let r = registry(true)?.ok_or("등록된 기기 목록을 열지 못했습니다.")?;
                Some(Arc::new(PhoneWatch::new(r, Client { transport: Box::new(Https { url }) }, signer.clone(), &computer_name())))
            }
            None => None,
        };
        let store = Store::open(folder().map(|f| f.join("receiver-state.json"))).map_err(text)?;
        let access = Arc::new(Http { authority: authority.clone(), signer: signer.clone() });
        let receiver = Arc::new(Receiver::new(authority.clone(), enrollment, signer.clone(), access, store));
        let relay_signer = signer.clone();
        let opener: RelayOpener = Box::new(move |own, tickets| RelayConnection::open_host(&authority, own, tickets, &*relay_signer));
        let started = Service::start_with_phones(receiver, Arc::new(WindowsPlatform::default()), opener, phones);
        *service().lock().unwrap_or_else(|e| e.into_inner()) = Some(started);
        Ok(status())
    }

    pub fn turn_off() -> WindowsScreenHostStatus {
        let taken = service().lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(s) = taken {
            s.stop();
        }
        status()
    }

    pub fn pause_input() -> Result<WindowsScreenHostStatus, String> {
        if let Some(s) = service().lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            s.pause_input().map_err(text)?;
        }
        Ok(status())
    }

    pub fn resume_input(window: isize) -> Result<WindowsScreenHostStatus, String> {
        if service().lock().unwrap_or_else(|e| e.into_inner()).is_none() {
            return Ok(status());
        }
        hello::require(window, "AgentsToZ: 원격 입력을 다시 넘깁니다").map_err(text)?;
        if let Some(s) = service().lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            s.resume_input().map_err(text)?;
        }
        Ok(status())
    }

    pub fn end_session() -> WindowsScreenHostStatus {
        if let Some(s) = service().lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            s.end_session();
        }
        status()
    }
}

#[cfg(windows)]
fn hwnd(window: &tauri::WebviewWindow) -> isize {
    window.hwnd().map(|h| h.0 as isize).unwrap_or(0)
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn get_windows_screen_host() -> Result<WindowsScreenHostStatus, String> {
    #[cfg(windows)]
    return blocking(|| Ok(imp::status())).await;
    #[cfg(not(windows))]
    return Ok(WindowsScreenHostStatus { phase: "off".into(), ..Default::default() });
}

/// 「원격 허용 켜기」/「끄기」. Turning on asks Windows Hello over this window first.
#[tauri::command]
pub(crate) async fn set_windows_screen_host_sharing(window: tauri::WebviewWindow, on: bool) -> Result<WindowsScreenHostStatus, String> {
    #[cfg(windows)]
    {
        let handle = hwnd(&window);
        return blocking(move || if on { imp::turn_on(handle) } else { Ok(imp::turn_off()) }).await;
    }
    #[cfg(not(windows))]
    {
        let _ = (window, on);
        Err("Windows에서만 쓸 수 있습니다.".into())
    }
}

/// 「직접 하기」: remote input pauses until handed back.
#[tauri::command]
pub(crate) async fn pause_windows_screen_host_input() -> Result<WindowsScreenHostStatus, String> {
    #[cfg(windows)]
    return blocking(imp::pause_input).await;
    #[cfg(not(windows))]
    return Err("Windows에서만 쓸 수 있습니다.".into());
}

/// 「다시 넘기기」: Windows Hello first, as the Mac asks for Touch ID.
#[tauri::command]
pub(crate) async fn resume_windows_screen_host_input(window: tauri::WebviewWindow) -> Result<WindowsScreenHostStatus, String> {
    #[cfg(windows)]
    {
        let handle = hwnd(&window);
        return blocking(move || imp::resume_input(handle)).await;
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        Err("Windows에서만 쓸 수 있습니다.".into())
    }
}

/// 「세션 끝내기」 at this PC.
#[tauri::command]
pub(crate) async fn end_windows_screen_host_session() -> Result<WindowsScreenHostStatus, String> {
    #[cfg(windows)]
    return blocking(|| Ok(imp::end_session())).await;
    #[cfg(not(windows))]
    return Err("Windows에서만 쓸 수 있습니다.".into());
}

/// 「iPhone·iPad 직접 등록 · QR…」: opens one QR window (120 s).
#[tauri::command]
pub(crate) async fn start_windows_screen_phone_qr() -> Result<WindowsScreenHostStatus, String> {
    #[cfg(windows)]
    return blocking(imp::start_qr).await;
    #[cfg(not(windows))]
    return Err("Windows에서만 쓸 수 있습니다.".into());
}

/// 「승인」 once the six digits match: Windows Hello over this window, as the Mac asks for Touch ID.
#[tauri::command]
pub(crate) async fn approve_windows_screen_phone_qr(window: tauri::WebviewWindow) -> Result<WindowsScreenHostStatus, String> {
    #[cfg(windows)]
    {
        let handle = hwnd(&window);
        return blocking(move || imp::approve_qr(handle)).await;
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        Err("Windows에서만 쓸 수 있습니다.".into())
    }
}

/// 「거절」 / 「닫기」 of the QR window.
#[tauri::command]
pub(crate) async fn cancel_windows_screen_phone_qr() -> Result<WindowsScreenHostStatus, String> {
    #[cfg(windows)]
    return blocking(|| Ok(imp::cancel_qr())).await;
    #[cfg(not(windows))]
    return Err("Windows에서만 쓸 수 있습니다.".into());
}

/// 「해지」 of one registered phone.
#[tauri::command]
pub(crate) async fn revoke_windows_screen_phone(id: String) -> Result<WindowsScreenHostStatus, String> {
    #[cfg(windows)]
    return blocking(move || imp::revoke_phone(&id)).await;
    #[cfg(not(windows))]
    {
        let _ = id;
        Err("Windows에서만 쓸 수 있습니다.".into())
    }
}
