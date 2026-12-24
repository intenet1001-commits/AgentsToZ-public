//! Native computer-use control stays in the signed sibling app. This module never posts input or grants TCC.
use serde_json::{json, Value};
use crate::computer_use_frame::MAX_REQUEST;
#[cfg(any(target_os = "macos", test))]
use crate::computer_use_frame::valid_id;
#[cfg(target_os = "macos")]
use crate::computer_use_frame::{reply_checked, NoReply, MAX_RESPONSE};

const AGENT_OPERATIONS: &[&str] = &["live-hands-target", "live-hands-point", "live-hands-stop", "status", "open-grant", "observe", "capture", "click", "press", "set-value", "receipt", "revoke", "revoke-session", "approval-status", "request-approval"];
const MANAGEMENT_OPERATIONS: &[&str] = &["status", "catalog", "approvals", "request-approval", "approval-status", "cancel-approval", "revoke", "revoke-session", "show-review", "disconnect-owner"];
const SCOPE_AGENT_OPERATIONS: &[&str] = &["scope-status", "scope-request-approval", "scope-approval-status", "scope-open-grant", "scope-observe", "scope-capture", "scope-click", "scope-type-text", "scope-key", "scope-scroll", "scope-drag", "scope-focus-app", "scope-act", "scope-receipt", "scope-revoke", "scope-revoke-session", "scope-disconnect-owner", "scope-standing-off",
    // The person's secret entry window (2026-11-22, phase 1): Control shows its own window and types the person's value;
    // only the request (requestId, purpose, the observed target's pid and start) and the result's receipt cross this link,
    // never a value.
    "scope-request-secret", "scope-secret-status", "scope-release-application",
    // A macOS consent prompt the person approves in Control's own window (2026-12-13): read it, ask for one button, read
    // the result. Only the person's click in that window presses anything.
    "scope-protected-inspect", "scope-protected-press", "scope-protected-status"];
const COMMUNITY_MANAGEMENT_OPERATIONS: &[&str] = &["community-prepare", "community-install", "community-status", "community-disable", "community-authorize", "community-refresh", "community-sign", "community-receive-status", "community-receive-restrict", "community-receive-review", "community-receive-review-status", "community-anchor-status", "community-anchor-propose"];
const SCOPE_MANAGEMENT_OPERATIONS: &[&str] = &["scope-status", "scope-catalog", "scope-request-approval", "scope-approval-status", "scope-revoke", "scope-revoke-session", "scope-disconnect-owner"];

/// The four receive-policy operations the sidecar may send on its private link: `Some(exact shape)`, `None` for any other.
/// `community-receive-status` is an older sidecar's exact two fields, or those plus `receiveProtocolVersion: 2` (2026-11-14),
/// which a newer Control answers with `rebindable`. An older Control refuses the extra field undispatched, and the sidecar
/// asks again in the two-field shape (src/communityReceiveAuthorization.ts).
#[cfg(any(target_os = "macos", test))]
fn community_receive_request(value: &Value) -> Option<bool> {
    let operation = value.get("operation").and_then(Value::as_str)?;
    let (count, valid) = match operation {
        "community-receive-status" => {
            let restricted = value.get("legacyRestricted").map(Value::is_boolean).unwrap_or(false);
            match value.get("receiveProtocolVersion") {
                None => (2, restricted),
                Some(version) => (3, restricted && version.is_u64() && version.as_u64() == Some(2)),
            }
        }
        "community-receive-restrict" => (2, value.get("change").map(Value::is_object).unwrap_or(false)),
        "community-receive-review" => (4, value.get("requestId").and_then(Value::as_str).map(valid_id).unwrap_or(false)
            && value.get("expectedRevision").and_then(Value::as_u64).map(|v|v<=9_007_199_254_740_991).unwrap_or(false)
            && value.get("change").map(Value::is_object).unwrap_or(false)),
        "community-receive-review-status" => (2, value.get("reviewId").and_then(Value::as_str).map(valid_id).unwrap_or(false)),
        _ => return None,
    };
    Some(valid && value.as_object().map(|o|o.len()) == Some(count))
}

/// Phase 1 C5: the two anchor operations the sidecar may send on its private link, in their exact shapes. `None` for any
/// other operation. Anything else naming either operation is refused before it reaches Control. Reading the anchor and
/// proposing one are the only anchor operations on any channel: confirming, leaving and clearing happen in Control's own
/// window, with the person's prompt.
#[cfg(any(target_os = "macos", test))]
fn community_anchor_request(value: &Value) -> Option<Result<Value, Value>> {
    let operation = value.get("operation").and_then(Value::as_str)?;
    if !matches!(operation, "community-anchor-status" | "community-anchor-propose") { return None; }
    let refused = json!({"success":false,"code":"invalid-request","notDispatched":true});
    let object = match value.as_object() { Some(object) => object, None => return Some(Err(refused)) };
    if operation == "community-anchor-status" {
        return Some(if object.len() == 1 { Ok(json!({"operation":"community-anchor-status"})) } else { Err(refused) });
    }
    let id = object.get("proposalId").and_then(Value::as_str);
    let anchor = object.get("anchor").and_then(Value::as_object);
    let id_valid = id.map(|id| valid_id(id) && id.bytes().all(|b| !b.is_ascii_uppercase())).unwrap_or(false);
    let anchor_valid = anchor.map(|anchor| {
        let text = |key: &str| anchor.get(key).and_then(Value::as_str);
        anchor.len() == 3
            && text("origin").map(|origin| origin.len() <= 261 && origin.starts_with("https://")).unwrap_or(false)
            && text("issuerPublicKey").map(|key| key.len() == 87).unwrap_or(false)
            && text("profileId").map(|profile| profile.len() == 36).unwrap_or(false)
    }).unwrap_or(false);
    if object.len() != 3 || !id_valid || !anchor_valid { return Some(Err(refused)); }
    Some(Ok(json!({"operation":"community-anchor-propose","proposalId":id,"anchor":object["anchor"]})))
}

fn native_request(mut value: Value, management: bool) -> Result<Vec<u8>, &'static str> {
    let object = value.as_object_mut().ok_or("invalid-request")?;
    if ["surface", "version", "v", "channel", "op"].iter().any(|key| object.contains_key(*key)) { return Err("reserved-field"); }
    let operation = object.get("operation").and_then(Value::as_str).ok_or("invalid-operation")?;
    let allowed = if management { MANAGEMENT_OPERATIONS } else { AGENT_OPERATIONS };
    let scoped_allowed = if management { SCOPE_MANAGEMENT_OPERATIONS } else { SCOPE_AGENT_OPERATIONS };
    let scoped = scoped_allowed.contains(&operation);
    let community = management && COMMUNITY_MANAGEMENT_OPERATIONS.contains(&operation);
    if !allowed.contains(&operation) && !scoped && !community { return Err("operation-not-allowed"); }
    let operation = operation.to_owned();
    object.remove("operation");
    object.insert("op".into(), json!(operation));
    object.insert("v".into(), json!(if community { 3 } else if scoped { 2 } else { 1 }));
    object.insert("channel".into(), json!(if management { "management" } else { "agent" }));
    let encoded = serde_json::to_vec(&value).map_err(|_| "invalid-request")?;
    if encoded.len() > MAX_REQUEST { return Err("request-too-large"); }
    Ok(encoded)
}

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn agentstoz_control_request(request: *const u8, length: usize, response: *mut *mut u8, response_length: *mut usize) -> i32;
    fn agentstoz_control_open() -> i32;
    fn agentstoz_community_enrollment_start() -> i32;
    fn agentstoz_control_response_free(response: *mut u8);
}

/// The listener self-checks the installed Main signature and audits each signed Viewer peer. It exposes no agent operations.
pub(crate) fn start_community_enrollment() {
    #[cfg(target_os = "macos")]
    { let _ = unsafe { agentstoz_community_enrollment_start() }; }
}

/// Native dispatch can have happened even when foreground coordination or the reply fails.
#[cfg(any(target_os = "macos", test))]
fn native_failure(result: i32) -> Value {
    let code = match result {
        -1 => "signed-main-required", -2 => "invalid-request", -3 => "helper-unavailable",
        -4 => "invalid-native-response", -5 => "native-outcome-unknown",
        -8 => "review-visibility-unconfirmed", _ => "unsupported-platform",
    };
    json!({"success":false,"code":code,"notDispatched":matches!(result,-1|-2|-6)})
}

pub(crate) fn request(value: Value, management: bool) -> Value {
    let encoded = match native_request(value, management) {
        Ok(value) => value,
        Err(code) => return json!({"success":false,"notDispatched":true,"code":code}),
    };
    #[cfg(target_os = "macos")]
    {
        let mut bytes = std::ptr::null_mut(); let mut length = 0;
        let result = unsafe { agentstoz_control_request(encoded.as_ptr(), encoded.len(), &mut bytes, &mut length) };
        if result != 0 {
            // A timeout, lost connection or failed review activation may follow dispatch.
            return native_failure(result);
        }
        if bytes.is_null() || !(2..=MAX_RESPONSE).contains(&length) {
            if !bytes.is_null() { unsafe { agentstoz_control_response_free(bytes); } }
            return json!({"success":false,"code":"invalid-native-response","notDispatched":false});
        }
        let parsed = serde_json::from_slice::<Value>(unsafe { std::slice::from_raw_parts(bytes, length) });
        unsafe { agentstoz_control_response_free(bytes); }
        return match parsed {
            Ok(value) if value.is_object() => value,
            _ => json!({"success":false,"code":"invalid-native-response","notDispatched":false}),
        };
    }
    #[cfg(not(target_os = "macos"))]
    { let _ = encoded; json!({"success":false,"code":"unsupported-platform","notDispatched":true}) }
}

/// Only status/catalog and an explicit human app-open action reach this management entry. No input method exists.
pub(crate) fn manage(operation: &str) -> Value {
    match operation {
        "status" | "catalog" | "scope-status" | "scope-catalog" => request(json!({"operation":operation}), true),
        "review" => request(json!({"operation":"show-review"}), true),
        "open" => {
            #[cfg(target_os = "macos")]
            { // The carried Control is installed or updated first (2026-11-07): this press is how a new Mac gets it.
              let problem=crate::screen_helper::ensure_control_installed();
              let code=unsafe {agentstoz_control_open()};
              let mut reply=json!({"success":code==0,"opened":code==0,"code":match code {0=>"opened",-1=>"signed-main-required",-7=>"signed-helper-required",-5=>"open-unconfirmed",_=>"helper-unavailable"}});
              // Why it is missing, in the installer's own words, only when the bridge found no signed Control.
              if code==-7 { if let Some(problem)=problem { reply["detail"]=json!(problem.chars().take(300).collect::<String>()); } }
              reply }
            #[cfg(not(target_os = "macos"))]
            {json!({"success":false,"code":"unsupported-platform"})}
        },
        _ => json!({"success":false,"code":"operation-not-allowed","notDispatched":true}),
    }
}

#[cfg(target_os = "macos")]
mod private_link {
    use super::*;
    use std::io::{ErrorKind, Read, Write};
    use std::os::fd::AsRawFd;
    use std::os::unix::net::UnixStream;
    use std::path::{Path, PathBuf};
    use std::os::unix::process::CommandExt;
    use std::process::Command;
    use std::time::Duration;

    /// No socket path or authority secret exists in argv, environment or app data. The child receives only its
    /// inherited endpoint number and must mark it close-on-exec before starting any agent children.
    pub(crate) struct ChildLink { parent: UnixStream, child: UnixStream }
    impl ChildLink {
        pub(crate) fn new() -> std::io::Result<Self> { let (parent, child) = UnixStream::pair()?; Ok(Self { parent, child }) }
        pub(crate) fn configure(&self, command: &mut Command, env_name: &'static str) {
            let descriptor = self.child.as_raw_fd();
            command.env(env_name, descriptor.to_string());
            unsafe { command.pre_exec(move || {
                let flags = libc::fcntl(descriptor, libc::F_GETFD);
                if flags < 0 || libc::fcntl(descriptor, libc::F_SETFD, flags & !libc::FD_CLOEXEC) < 0 { return Err(std::io::Error::last_os_error()); }
                Ok(())
            }); }
        }
        /// `log` is the sidecar's own log file and `sidecar` its process id. When the link ends, one content-free
        /// line records why (C1); the pid ties it to that run's `[Sidecar] ... boot=<id> pid=<pid>` line (C2).
        pub(crate) fn start(self, log: PathBuf, sidecar: u32, remote_capability: &str) {
            let invite_link = crate::phone_invite::Primary::new(remote_capability);
            drop(self.child);
            let _ = std::thread::Builder::new().name("computer-use-private-link".into())
                .spawn(move || {
                    // 외부 AI 서비스 스위치: Main answers the sidecar's one owner-key request itself, once per link. The
                    // delivery counts only while this link is served: Main signs owner bodies only while one is live.
                    let key_link = crate::external_ai_owner::OwnerKeyLink::new();
                    let (end, replies) = serve(self.parent, |value| invite_link.request(&value)
                        .or_else(|| external_ai_owner_key_request(&value, &key_link))
                        .unwrap_or_else(|| agent_request(value)));
                    drop(invite_link);
                    drop(key_link);
                    record_end(&log, "primary", sidecar, end, replies);
                    // Sidecar death retires its authority even while the main app remains alive. This call only
                    // revokes the audited main owner; no PID or credential can select somebody else.
                    retire_owner(|value| request(value, true));
                });
        }
        pub(crate) fn start_community_reserve(self, log: PathBuf, sidecar: u32) {
            drop(self.child);
            let _ = std::thread::Builder::new().name("community-identity-private-reserve".into())
                .spawn(move || {
                    let (end, replies) = serve(self.parent, community_reserve_request);
                    record_end(&log, "reserve", sidecar, end, replies);
                });
        }
    }

    /// Why Main stopped serving one private link. Main never reopens an inherited link, so each value is final for
    /// that sidecar. The names are the log's vocabulary (Tailscale design §4.6): they carry no frame content.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum LinkEnd {
        /// The sidecar closed or reset its end (between frames or part-way through one).
        PeerEof,
        /// Reading failed for another reason.
        ReadError,
        /// The first byte of a length header arrived, the other three did not within the read deadline.
        HeaderTimeout,
        /// The header arrived, the body it announced did not within the read deadline.
        BodyTimeout,
        /// The header announced more than `MAX_REQUEST` bytes. Nothing was read past it.
        OversizeRequest,
        /// The body (or a length under two bytes) was not a version-1 envelope. Nothing was dispatched.
        MalformedFrame,
        /// The answer was larger than `MAX_RESPONSE`, so no reply could be sent.
        OversizeResponse,
        /// The sidecar did not take the reply within the write deadline. Main gave up first (hypothesis H1).
        WriteTimeout,
        /// Writing the reply failed for another reason, such as the sidecar's end already being closed.
        WriteError,
    }
    impl LinkEnd {
        fn code(self) -> &'static str {
            match self {
                LinkEnd::PeerEof => "peer-eof",
                LinkEnd::ReadError => "read-error",
                LinkEnd::HeaderTimeout => "header-timeout",
                LinkEnd::BodyTimeout => "body-timeout",
                LinkEnd::OversizeRequest => "oversize-request",
                LinkEnd::MalformedFrame => "malformed-frame",
                LinkEnd::OversizeResponse => "oversize-response",
                LinkEnd::WriteTimeout => "write-timeout",
                LinkEnd::WriteError => "write-error",
            }
        }
        /// A failed read. A timeout keeps the stage it happened in; `WouldBlock` is how macOS reports `SO_RCVTIMEO`.
        fn reading(error: &std::io::Error, timeout: LinkEnd) -> LinkEnd {
            match error.kind() {
                ErrorKind::UnexpectedEof | ErrorKind::ConnectionReset | ErrorKind::ConnectionAborted => LinkEnd::PeerEof,
                ErrorKind::WouldBlock | ErrorKind::TimedOut => timeout,
                _ => LinkEnd::ReadError,
            }
        }
        /// A failed write. `WouldBlock` is how macOS reports `SO_SNDTIMEO`; a closed peer gives `BrokenPipe`.
        fn writing(error: &std::io::Error) -> LinkEnd {
            match error.kind() {
                ErrorKind::WouldBlock | ErrorKind::TimedOut => LinkEnd::WriteTimeout,
                _ => LinkEnd::WriteError,
            }
        }
    }

    /// The line Main adds to the sidecar's log when a link ends, beside the sidecar's own
    /// `[ComputerUseMainLink] <time> closed <code> after <n> replies`. Release builds keep no Rust log, so this shared
    /// file is where both sides of one link end up. Only the link name, the reason and a count: no frame content.
    fn end_line(now: &str, link: &str, sidecar: u32, end: LinkEnd, replies: u64) -> String {
        format!("[ComputerUseMainLink] {now} main link={link} sidecar={sidecar} ended {} after {replies} replies\n", end.code())
    }
    fn record_end(log: &Path, link: &str, sidecar: u32, end: LinkEnd, replies: u64) {
        let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        // One short append-mode write: it lands whole after whatever the sidecar wrote last. A failure only loses
        // this line; the link has already ended either way.
        if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(log) {
            let _ = file.write_all(end_line(&now, link, sidecar, end, replies).as_bytes());
        }
    }
    // A lost primary still retires tool grants. The reserve can renew the Agent and Teams identities
    // through Control's existing purpose checks. It carries no input, approval or enrollment operations.
    fn community_reserve_request(value: Value) -> Value {
        match value.get("operation").and_then(Value::as_str) {
            Some("community-component-context" | "community-component-refresh" | "community-anchor-status") => agent_request(value),
            Some("community-component-sign") if matches!(value.get("purpose").and_then(Value::as_str), Some("agent" | "teams")) => agent_request(value),
            _ => json!({"success":false,"code":"operation-not-allowed","notDispatched":true}),
        }
    }
    /// The sidecar's `external-ai-owner-key` request on the primary link (never the reserve): the exact body only, the
    /// key once per link, then `{refused:true}` (src/external-ai/ownerKey.ts). `None` for any other operation.
    fn external_ai_owner_key_request(value: &Value, answered: &crate::external_ai_owner::OwnerKeyLink) -> Option<Value> {
        if value.get("operation").and_then(Value::as_str) != Some("external-ai-owner-key") { return None; }
        if value.as_object().map(|object| object.len()) != Some(1) {
            return Some(json!({"success":false,"code":"invalid-request","notDispatched":true}));
        }
        Some(crate::external_ai_owner::owner_key_answer(answered))
    }
    fn retire_owner(mut invoke: impl FnMut(Value) -> Value) {
        let _ = invoke(json!({"operation":"disconnect-owner"}));
        // An older helper's v2 refusal must not prevent the existing v1 retirement above.
        let _ = invoke(json!({"operation":"scope-disconnect-owner"}));
    }
    /// Read-only community authority query from the inherited, verified Main link. It cannot create/install grants.
    fn agent_request(value: Value) -> Value {
        if value.get("operation").and_then(Value::as_str) == Some("community-adapter-authorize") {
            let capability = value.get("capability").and_then(Value::as_str);
            if value.as_object().map(|object| object.len()) != Some(2)
                || !matches!(capability, Some("computer-use.agent-settings" | "computer-use.browser")) {
                return json!({"success":false,"code":"invalid-request","notDispatched":true});
            }
            // Native FFI verifies this installed Main process and Control's signing identity on every call.
            return request(json!({"operation":"community-authorize","capability":capability}), true);
        }
        if let Some(valid) = community_receive_request(&value) {
            if !valid {return json!({"success":false,"code":"invalid-request","notDispatched":true});}
            return request(value,true);
        }
        match value.get("operation").and_then(Value::as_str) {
            Some("community-component-context") => {
                if value.as_object().map(|object| object.len()) != Some(1) {
                    return json!({"success":false,"code":"invalid-request","notDispatched":true});
                }
                return request(json!({"operation":"community-status"}), true);
            }
            Some("community-component-refresh") => {
                if value.as_object().map(|object| object.len()) != Some(3)
                    || !value.get("requestId").and_then(Value::as_str).map(valid_id).unwrap_or(false)
                    || !value.get("envelope").map(Value::is_object).unwrap_or(false) {
                    return json!({"success":false,"code":"invalid-request","notDispatched":true});
                }
                return request(json!({"operation":"community-refresh","requestId":value["requestId"],"envelope":value["envelope"]}), true);
            }
            Some("community-component-sign") => {
                let purpose = value.get("purpose").and_then(Value::as_str);
                let payload = value.get("payload");
                let kind = payload.and_then(|object| object.get("kind")).and_then(Value::as_str);
                if value.as_object().map(|object| object.len()) != Some(3)
                    || !matches!(purpose, Some("agent" | "teams" | "mobile-agent" | "mobile-teams" | "mobile-agent-settings" | "mobile-browser"))
                    || !payload.map(Value::is_object).unwrap_or(false)
                    || !matches!(kind, Some("access" | "relay-bind" | "handshake" | "mobile-host-handshake" | "approval-challenge")) {
                    return json!({"success":false,"code":"invalid-request","notDispatched":true});
                }
                // 기기 간 결재 (2026-12-11): Control signs an approval challenge for the phone OPS channel only.
                if (purpose.unwrap_or("").starts_with("mobile-") && kind == Some("handshake"))
                    || (!purpose.unwrap_or("").starts_with("mobile-") && kind == Some("mobile-host-handshake"))
                    || (kind == Some("approval-challenge") && purpose != Some("mobile-agent")) {
                    return json!({"success":false,"code":"invalid-request","notDispatched":true});
                }
                // Control validates its exact purpose/capability, issuer, subject, transcript and key before signing.
                return request(json!({"operation":"community-sign","purpose":purpose,"payload":payload}), true);
            }
            _ => {}
        }
        // Read-only anchor status and a proposal that only waits for the person in Control's own window (Phase 1 C5).
        if let Some(decided) = community_anchor_request(&value) {
            return match decided { Ok(native) => request(native, true), Err(refused) => refused };
        }
        request(value, false)
    }
    /// One outstanding operation, bounded frames, no retry or unbounded queue. EOF retires this private channel.
    /// Returns why it ended and how many replies it sent, for the link's log line. Deadlines are unchanged (C11 is
    /// a separate decision): an idle link waits forever, a started frame gets 5 s, a reply gets 8 s.
    fn serve(stream: UnixStream, invoke: impl Fn(Value) -> Value) -> (LinkEnd, u64) {
        serve_with(stream, invoke, Duration::from_secs(5), Duration::from_secs(8))
    }
    fn serve_with(mut stream: UnixStream, invoke: impl Fn(Value) -> Value, read_deadline: Duration, write_deadline: Duration) -> (LinkEnd, u64) {
        let _ = stream.set_write_timeout(Some(write_deadline));
        let mut replies = 0u64;
        loop {
            let _ = stream.set_read_timeout(None);
            let mut length = [0u8;4];
            if let Err(error) = stream.read_exact(&mut length[..1]) { return (LinkEnd::reading(&error, LinkEnd::HeaderTimeout), replies); }
            let _ = stream.set_read_timeout(Some(read_deadline));
            if let Err(error) = stream.read_exact(&mut length[1..]) { return (LinkEnd::reading(&error, LinkEnd::HeaderTimeout), replies); }
            let size = u32::from_be_bytes(length) as usize;
            if size > MAX_REQUEST { return (LinkEnd::OversizeRequest, replies); }
            if size < 2 { return (LinkEnd::MalformedFrame, replies); }
            let mut body = vec![0;size];
            if let Err(error) = stream.read_exact(&mut body) { return (LinkEnd::reading(&error, LinkEnd::BodyTimeout), replies); }
            let bytes = match reply_checked(&body, &invoke) {
                Ok(bytes) => bytes,
                Err(NoReply::Malformed) => return (LinkEnd::MalformedFrame, replies),
                Err(NoReply::TooLarge) => return (LinkEnd::OversizeResponse, replies),
            };
            if let Err(error) = stream.write_all(&(bytes.len() as u32).to_be_bytes()).and_then(|()| stream.write_all(&bytes)) {
                return (LinkEnd::writing(&error), replies);
            }
            replies += 1;
        }
    }
    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn phone_invites_are_not_agent_management_or_reserve_operations() {
            for op in ["community-invite-ready", "community-invite-cancel", "community-invite-bind", "phone-invite-consume"] {
                let input=json!({"operation":op});
                assert!(native_request(input.clone(),false).is_err());
                assert!(native_request(input.clone(),true).is_err());
                assert_eq!(community_reserve_request(input)["notDispatched"],true);
            }
        }
        #[test]
        fn the_external_ai_owner_key_is_answered_once_per_link_and_never_on_the_reserve() {
            let answered = crate::external_ai_owner::OwnerKeyLink::new();
            assert_eq!(external_ai_owner_key_request(&json!({"operation":"external-ai-owner-key","extra":1}), &answered),
                Some(json!({"success":false,"code":"invalid-request","notDispatched":true})));
            assert_eq!(external_ai_owner_key_request(&json!({"operation":"community-prepare"}), &answered), None);
            let first = external_ai_owner_key_request(&json!({"operation":"external-ai-owner-key"}), &answered).unwrap();
            assert_eq!(first.get("key").and_then(Value::as_str).map(str::len), Some(64));
            assert_eq!(external_ai_owner_key_request(&json!({"operation":"external-ai-owner-key"}), &answered), Some(json!({"refused":true})));
            assert_eq!(community_reserve_request(json!({"operation":"external-ai-owner-key"})),
                json!({"success":false,"code":"operation-not-allowed","notDispatched":true}));
        }
        #[test]
        fn community_adapter_cannot_widen_its_readonly_management_query() {
            assert_eq!(agent_request(json!({"operation":"community-adapter-authorize","capability":"screen.control"})),
                json!({"success":false,"code":"invalid-request","notDispatched":true}));
            assert_eq!(agent_request(json!({"operation":"community-adapter-authorize","capability":"computer-use.browser","op":"community-install"})),
                json!({"success":false,"code":"invalid-request","notDispatched":true}));
            assert_eq!(agent_request(json!({"operation":"community-prepare","profileId":"spoof"})),
                json!({"success":false,"code":"operation-not-allowed","notDispatched":true}));
        }
        #[test]
        fn community_component_private_queries_cannot_supply_channels_keys_or_opaque_signatures() {
            for input in [
                json!({"operation":"community-component-context","agentDeviceId":"spoof"}),
                json!({"operation":"community-component-refresh","requestId":"bad","envelope":{}}),
                json!({"operation":"community-component-sign","purpose":"browser","payload":{"kind":"access"}}),
                json!({"operation":"community-component-sign","purpose":"agent","payload":{"kind":"raw","bytes":"opaque"}}),
                json!({"operation":"community-component-sign","purpose":"teams","payload":{"kind":"handshake"},"channel":"management"}),
            ] {
                assert_eq!(agent_request(input), json!({"success":false,"code":"invalid-request","notDispatched":true}));
            }
        }
        #[test]
        fn community_reserve_rejects_input_grants_and_other_signing_purposes() {
            for input in [
                json!({"operation":"scope-open-grant"}),
                json!({"operation":"click"}),
                json!({"operation":"community-anchor-propose"}),
                json!({"operation":"community-receive-review"}),
                json!({"operation":"community-component-sign","purpose":"mobile-teams","payload":{"kind":"mobile-host-handshake"}}),
                json!({"operation":"community-component-sign","purpose":"mobile-agent","payload":{"kind":"access"}}),
                json!({"operation":"community-component-sign","purpose":"mobile-agent","payload":{"kind":"approval-challenge"}}),
            ] {
                assert_eq!(community_reserve_request(input),
                    json!({"success":false,"code":"operation-not-allowed","notDispatched":true}));
            }
            for input in [
                json!({"operation":"community-component-context","role":"admin"}),
                json!({"operation":"community-component-refresh","requestId":"bad","envelope":{}}),
                json!({"operation":"community-component-sign","purpose":"agent","payload":{"kind":"raw"}}),
                json!({"operation":"community-component-sign","purpose":"teams","payload":{"kind":"raw"}}),
                json!({"operation":"community-component-sign","purpose":"teams","payload":{"kind":"mobile-host-handshake"}}),
                json!({"operation":"community-component-sign","purpose":"agent","payload":{"kind":"approval-challenge"}}),
                json!({"operation":"community-component-sign","purpose":"teams","payload":{"kind":"approval-challenge"}}),
            ] {
                assert_eq!(community_reserve_request(input),
                    json!({"success":false,"code":"invalid-request","notDispatched":true}));
            }
        }
        #[test]
        fn eof_retirement_covers_both_scope_generations_even_if_one_is_refused() {
            let mut calls=Vec::new();
            retire_owner(|value| { calls.push(value); json!({"success":false}) });
            assert_eq!(calls,vec![json!({"operation":"disconnect-owner"}),json!({"operation":"scope-disconnect-owner"})]);
        }
        #[test]
        fn private_channel_preserves_id_and_never_accepts_extra_envelope_authority() {
            let (server,mut client)=UnixStream::pair().unwrap();
            let worker=std::thread::spawn(move||serve(server,|request|json!({"success":request["operation"]=="status"})));
            let input=json!({"version":1,"id":"01234567-0123-0123-0123-0123456789ab","request":{"operation":"status"}});
            let bytes=serde_json::to_vec(&input).unwrap();
            client.write_all(&(bytes.len() as u32).to_be_bytes()).unwrap();client.write_all(&bytes).unwrap();
            let mut size=[0;4];client.read_exact(&mut size).unwrap();let mut out=vec![0;u32::from_be_bytes(size)as usize];client.read_exact(&mut out).unwrap();
            let reply:Value=serde_json::from_slice(&out).unwrap();assert_eq!(reply["id"],input["id"]);assert_eq!(reply["response"]["success"],true);
            drop(client);assert_eq!(worker.join().unwrap(),(LinkEnd::PeerEof,1));
        }
        #[test]
        fn oversized_private_frame_never_invokes_native_code() {
            let (server,mut client)=UnixStream::pair().unwrap();
            let worker=std::thread::spawn(move||serve(server,|_|panic!("must not dispatch")));
            client.write_all(&((MAX_REQUEST+1)as u32).to_be_bytes()).unwrap();
            assert_eq!(worker.join().unwrap(),(LinkEnd::OversizeRequest,0));drop(client);
        }

        const ID: &str = "01234567-0123-0123-0123-0123456789ab";
        fn frame(body: &[u8]) -> Vec<u8> { let mut bytes = (body.len() as u32).to_be_bytes().to_vec(); bytes.extend_from_slice(body); bytes }
        fn envelope() -> Vec<u8> { frame(&serde_json::to_vec(&json!({"version":1,"id":ID,"request":{"operation":"status"}})).unwrap()) }
        /// Runs `serve` with short deadlines on a link whose sidecar end has already written `sent`, keeps that end
        /// open (unread) until `serve` returns, then gives the reason and reply count.
        fn ended(sent: &[u8], invoke: impl Fn(Value) -> Value + Send + 'static) -> (LinkEnd, u64) {
            let (server, mut client) = UnixStream::pair().unwrap();
            client.write_all(sent).unwrap();
            let worker = std::thread::spawn(move || serve_with(server, invoke, Duration::from_millis(150), Duration::from_millis(150)));
            let end = worker.join().unwrap();
            drop(client);
            end
        }

        #[test]
        fn serve_reports_why_it_ended() {
            let never = |_: Value| -> Value { panic!("must not dispatch") };
            // The sidecar went away before a frame, and after one reply.
            let (server, client) = UnixStream::pair().unwrap();
            drop(client);
            assert_eq!(serve(server, never), (LinkEnd::PeerEof, 0));
            // A frame started but stalled: in its header, then in its body.
            assert_eq!(ended(&[0], never), (LinkEnd::HeaderTimeout, 0));
            assert_eq!(ended(&[0, 0, 0, 10, b'{'], never), (LinkEnd::BodyTimeout, 0));
            // Sizes and envelopes that are never dispatched.
            assert_eq!(ended(&((MAX_REQUEST + 1) as u32).to_be_bytes(), never), (LinkEnd::OversizeRequest, 0));
            assert_eq!(ended(&1u32.to_be_bytes(), never), (LinkEnd::MalformedFrame, 0));
            assert_eq!(ended(&frame(br#"{"version":2,"id":"x","request":{}}"#), never), (LinkEnd::MalformedFrame, 0));
            // An answer too large to send.
            assert_eq!(ended(&envelope(), |_| json!({"text": "x".repeat(MAX_RESPONSE)})), (LinkEnd::OversizeResponse, 0));
            // The sidecar did not read a reply bigger than the socket buffer within the write deadline.
            assert_eq!(ended(&envelope(), |_| json!({"text": "x".repeat(500_000)})), (LinkEnd::WriteTimeout, 0));
            // Two replies, then a stall in the third frame: the count is the replies actually written.
            let mut three = envelope(); three.extend(envelope()); three.push(0);
            assert_eq!(ended(&three, |_| json!({"success": true})), (LinkEnd::HeaderTimeout, 2));
        }

        #[test]
        fn a_reply_to_a_sidecar_that_already_left_is_a_write_error() {
            let (server, mut client) = UnixStream::pair().unwrap();
            client.write_all(&envelope()).unwrap();
            let (left, wait) = std::sync::mpsc::channel::<()>();
            // The answer is produced only after the sidecar's end is gone, so the write meets a closed peer.
            let worker = std::thread::spawn(move || serve(server, move |_| { let _ = wait.recv(); json!({"success": true}) }));
            drop(client);
            left.send(()).unwrap();
            assert_eq!(worker.join().unwrap(), (LinkEnd::WriteError, 0));
        }

        #[test]
        fn io_errors_map_to_the_stage_they_happened_in() {
            let error = |kind| std::io::Error::from(kind);
            for kind in [ErrorKind::UnexpectedEof, ErrorKind::ConnectionReset, ErrorKind::ConnectionAborted] {
                assert_eq!(LinkEnd::reading(&error(kind), LinkEnd::BodyTimeout), LinkEnd::PeerEof);
            }
            for kind in [ErrorKind::WouldBlock, ErrorKind::TimedOut] {
                assert_eq!(LinkEnd::reading(&error(kind), LinkEnd::HeaderTimeout), LinkEnd::HeaderTimeout);
                assert_eq!(LinkEnd::reading(&error(kind), LinkEnd::BodyTimeout), LinkEnd::BodyTimeout);
                assert_eq!(LinkEnd::writing(&error(kind)), LinkEnd::WriteTimeout);
            }
            assert_eq!(LinkEnd::reading(&error(ErrorKind::PermissionDenied), LinkEnd::HeaderTimeout), LinkEnd::ReadError);
            assert_eq!(LinkEnd::writing(&error(ErrorKind::BrokenPipe)), LinkEnd::WriteError);
        }

        #[test]
        fn the_log_line_names_the_link_reason_and_count_only() {
            assert_eq!(end_line("2026-12-06T05:10:00.123Z", "primary", 4242, LinkEnd::WriteTimeout, 34),
                "[ComputerUseMainLink] 2026-12-06T05:10:00.123Z main link=primary sidecar=4242 ended write-timeout after 34 replies\n");
            let codes = [LinkEnd::PeerEof, LinkEnd::ReadError, LinkEnd::HeaderTimeout, LinkEnd::BodyTimeout, LinkEnd::OversizeRequest,
                LinkEnd::MalformedFrame, LinkEnd::OversizeResponse, LinkEnd::WriteTimeout, LinkEnd::WriteError].map(LinkEnd::code);
            assert_eq!(codes.iter().collect::<std::collections::BTreeSet<_>>().len(), codes.len(), "each reason has its own code");
            assert!(codes.iter().all(|code| code.bytes().all(|byte| byte.is_ascii_lowercase() || byte == b'-')));
            // Appends after what the sidecar already wrote; never truncates.
            let dir = std::env::temp_dir().join(format!("agentstoz-link-end-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            let log = dir.join("api-sidecar.log");
            std::fs::write(&log, "sidecar line\n").unwrap();
            record_end(&log, "reserve", 7, LinkEnd::PeerEof, 0);
            record_end(&log, "primary", 7, LinkEnd::PeerEof, 3);
            let text = std::fs::read_to_string(&log).unwrap();
            let lines: Vec<_> = text.lines().collect();
            assert_eq!(lines.len(), 3);
            assert_eq!(lines[0], "sidecar line");
            assert!(lines[1].ends_with(" main link=reserve sidecar=7 ended peer-eof after 0 replies"));
            assert!(lines[2].ends_with(" main link=primary sidecar=7 ended peer-eof after 3 replies"));
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}
#[cfg(target_os = "macos")]
pub(crate) use private_link::ChildLink;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn community_management_never_enters_agent_channel() {
        for operation in COMMUNITY_MANAGEMENT_OPERATIONS {
            assert_eq!(native_request(json!({"operation":operation}), false), Err("operation-not-allowed"));
            let result: Value = serde_json::from_slice(&native_request(json!({"operation":operation}), true).unwrap()).unwrap();
            assert_eq!(result["v"], 3); assert_eq!(result["channel"], "management"); assert_eq!(result["op"], *operation);
        }
    }
    #[test] fn community_anchor_shapes_are_exact() {
        let anchor = json!({"origin":"https://fixture.workers.dev","issuerPublicKey":"B".repeat(87),"profileId":"51c574e8-2109-4065-92e0-66523c206fe8"});
        let id = "0f8fad5b-d9cb-469f-a165-70867728950e";
        assert_eq!(community_anchor_request(&json!({"operation":"status"})), None);
        assert_eq!(community_anchor_request(&json!({"operation":"community-status"})), None);
        assert_eq!(community_anchor_request(&json!({"operation":"community-anchor-status"})), Some(Ok(json!({"operation":"community-anchor-status"}))));
        let propose = json!({"operation":"community-anchor-propose","proposalId":id,"anchor":anchor});
        assert_eq!(community_anchor_request(&propose), Some(Ok(propose.clone())));
        // What reaches Control is a v3 management request with exactly these fields.
        let wire: Value = serde_json::from_slice(&native_request(community_anchor_request(&propose).unwrap().unwrap(), true).unwrap()).unwrap();
        assert_eq!(wire, json!({"v":3,"channel":"management","op":"community-anchor-propose","proposalId":id,"anchor":anchor}));
        let status: Value = serde_json::from_slice(&native_request(json!({"operation":"community-anchor-status"}), true).unwrap()).unwrap();
        assert_eq!(status, json!({"v":3,"channel":"management","op":"community-anchor-status"}));
        let with = |key: &str, value: Value| { let mut next = anchor.clone(); next[key] = value; next };
        let without = |key: &str| { let mut next = anchor.clone(); next.as_object_mut().unwrap().remove(key); next };
        let refused = Some(Err(json!({"success":false,"code":"invalid-request","notDispatched":true})));
        for input in [
            json!({"operation":"community-anchor-status","extra":1}),
            json!({"operation":"community-anchor-status","channel":"management"}),
            json!({"operation":"community-anchor-propose","proposalId":id}),
            json!({"operation":"community-anchor-propose","anchor":anchor}),
            json!({"operation":"community-anchor-propose","proposalId":id,"anchor":anchor,"v":3}),
            json!({"operation":"community-anchor-propose","proposalId":"0F8FAD5B-D9CB-469F-A165-70867728950E","anchor":anchor}),
            json!({"operation":"community-anchor-propose","proposalId":"0f8fad5b-d9cb-469f-a165-70867728950","anchor":anchor}),
            json!({"operation":"community-anchor-propose","proposalId":7,"anchor":anchor}),
            json!({"operation":"community-anchor-propose","proposalId":id,"anchor":"https://fixture.workers.dev"}),
            json!({"operation":"community-anchor-propose","proposalId":id,"anchor":with("extra", json!("x"))}),
            json!({"operation":"community-anchor-propose","proposalId":id,"anchor":without("profileId")}),
            json!({"operation":"community-anchor-propose","proposalId":id,"anchor":with("origin", json!("http://fixture.workers.dev"))}),
            json!({"operation":"community-anchor-propose","proposalId":id,"anchor":with("origin", json!(format!("https://{}", "a".repeat(254))))}),
            json!({"operation":"community-anchor-propose","proposalId":id,"anchor":with("origin", json!(1))}),
            json!({"operation":"community-anchor-propose","proposalId":id,"anchor":with("issuerPublicKey", json!("B".repeat(86)))}),
            json!({"operation":"community-anchor-propose","proposalId":id,"anchor":with("issuerPublicKey", json!("B".repeat(88)))}),
            json!({"operation":"community-anchor-propose","proposalId":id,"anchor":with("profileId", json!("51c574e8"))}),
        ] {
            assert_eq!(community_anchor_request(&input), refused, "{input}");
        }
        // The longest accepted origin is 261 bytes ("https://" + a 253-byte host).
        assert!(matches!(community_anchor_request(&json!({"operation":"community-anchor-propose","proposalId":id,
            "anchor":with("origin", json!(format!("https://{}", "a".repeat(253))))})), Some(Ok(_))));
        // Neither reaches the agent channel.
        for operation in ["community-anchor-status", "community-anchor-propose"] {
            assert_eq!(native_request(json!({"operation":operation}), false), Err("operation-not-allowed"));
        }
    }
    /// An older sidecar's exact status read, and the newer one that names receive protocol 2; nothing else gets through.
    #[test] fn community_receive_shapes_are_exact_in_both_protocols() {
        let id = "0f8fad5b-d9cb-469f-a165-70867728950e";
        for valid in [json!({"operation":"community-receive-status","legacyRestricted":false}),
            json!({"operation":"community-receive-status","legacyRestricted":true,"receiveProtocolVersion":2}),
            json!({"operation":"community-receive-restrict","change":{"allowRemote":false}}),
            json!({"operation":"community-receive-review","requestId":id,"expectedRevision":3,"change":{"allowRemote":true}}),
            json!({"operation":"community-receive-review-status","reviewId":id})] {
            assert_eq!(community_receive_request(&valid), Some(true), "{valid}");
        }
        for invalid in [json!({"operation":"community-receive-status"}),
            json!({"operation":"community-receive-status","legacyRestricted":"false"}),
            json!({"operation":"community-receive-status","legacyRestricted":false,"receiveProtocolVersion":1}),
            json!({"operation":"community-receive-status","legacyRestricted":false,"receiveProtocolVersion":3}),
            json!({"operation":"community-receive-status","legacyRestricted":false,"receiveProtocolVersion":"2"}),
            json!({"operation":"community-receive-status","legacyRestricted":false,"receiveProtocolVersion":2.5}),
            json!({"operation":"community-receive-status","legacyRestricted":false,"receiveProtocolVersion":true}),
            json!({"operation":"community-receive-status","legacyRestricted":false,"receiveProtocolVersion":2,"extra":1}),
            json!({"operation":"community-receive-status","legacyRestricted":false,"rebindable":true}),
            json!({"operation":"community-receive-review-status","reviewId":id,"receiveProtocolVersion":2})] {
            assert_eq!(community_receive_request(&invalid), Some(false), "{invalid}");
        }
        assert_eq!(community_receive_request(&json!({"operation":"community-status"})), None);
    }
    #[test] fn no_anchor_confirm_reset_or_clear_operation_exists() {
        let lists = [AGENT_OPERATIONS, MANAGEMENT_OPERATIONS, SCOPE_AGENT_OPERATIONS, COMMUNITY_MANAGEMENT_OPERATIONS, SCOPE_MANAGEMENT_OPERATIONS];
        let anchor_ops: Vec<&str> = lists.iter().flat_map(|list| list.iter().copied()).filter(|op| op.contains("anchor")).collect();
        assert_eq!(anchor_ops, vec!["community-anchor-status", "community-anchor-propose"]);
        for operation in ["community-anchor-confirm", "community-anchor-reset", "community-anchor-clear", "community-anchor-write",
                          "community-anchor-pin", "community-anchor-activate", "community-anchor-delete"] {
            assert_eq!(community_anchor_request(&json!({"operation":operation})), None);
            for management in [false, true] {
                assert_eq!(native_request(json!({"operation":operation}), management), Err("operation-not-allowed"), "{operation}");
            }
            assert_eq!(manage(operation), json!({"success":false,"code":"operation-not-allowed","notDispatched":true}));
        }
        // The management entry the main app's own screens use names no anchor operation at all.
        for operation in ["community-anchor-status", "community-anchor-propose"] {
            assert_eq!(manage(operation), json!({"success":false,"code":"operation-not-allowed","notDispatched":true}));
        }
    }
    #[test] fn review_activation_failure_is_unconfirmed_not_a_safe_to_replay_refusal() {
        assert_eq!(native_failure(-8), json!({"success":false,"code":"review-visibility-unconfirmed","notDispatched":false}));
        assert_eq!(native_failure(-5), json!({"success":false,"code":"native-outcome-unknown","notDispatched":false}));
        assert_eq!(native_failure(-1), json!({"success":false,"code":"signed-main-required","notDispatched":true}));
        assert_eq!(native_failure(-6)["notDispatched"], true);
    }
    #[test] fn agent_cannot_catalog_or_promote_its_surface() {
        assert_eq!(native_request(json!({"operation":"catalog"}),false),Err("operation-not-allowed"));
        assert_eq!(native_request(json!({"operation":"status","surface":"management"}),false),Err("reserved-field"));
        assert_eq!(native_request(json!({"operation":"status","version":1}),false),Err("reserved-field"));
        let parsed:Value=serde_json::from_slice(&native_request(json!({"operation":"status"}),false).unwrap()).unwrap();
        assert_eq!(parsed["channel"],"agent");assert_eq!(parsed["v"],1);assert_eq!(parsed["op"],"status");
        assert!(parsed.get("operation").is_none());
        for key in ["v","channel","op"] { assert_eq!(native_request(json!({"operation":"status",(key):"management"}),false),Err("reserved-field")); }
        assert_eq!(native_request(json!({"operation":"show-review"}),false),Err("operation-not-allowed"));
        assert!(native_request(json!({"operation":"show-review"}),true).is_ok());
        assert_eq!(native_request(json!({"operation":"disconnect-owner"}),false),Err("operation-not-allowed"));
        assert!(native_request(json!({"operation":"disconnect-owner"}),true).is_ok());
    }
    #[test] fn scoped_envelopes_are_v2_and_keep_management_off_the_agent_channel() {
        for operation in SCOPE_AGENT_OPERATIONS {
            let parsed:Value=serde_json::from_slice(&native_request(json!({"operation":operation}),false).unwrap()).unwrap();
            assert_eq!(parsed["v"],2);assert_eq!(parsed["op"],*operation);assert_eq!(parsed["channel"],"agent");
            if !SCOPE_MANAGEMENT_OPERATIONS.contains(operation) { assert_eq!(native_request(json!({"operation":operation}),true),Err("operation-not-allowed")); }
        }
        for operation in SCOPE_MANAGEMENT_OPERATIONS {
            let parsed:Value=serde_json::from_slice(&native_request(json!({"operation":operation}),true).unwrap()).unwrap();
            assert_eq!(parsed["v"],2);assert_eq!(parsed["channel"],"management");
            if !SCOPE_AGENT_OPERATIONS.contains(operation) { assert_eq!(native_request(json!({"operation":operation}),false),Err("operation-not-allowed")); }
        }
        for key in ["v","channel","op","version","surface"] {
            assert_eq!(native_request(json!({"operation":"scope-status",(key):"spoof"}),false),Err("reserved-field"));
        }
    }
    #[test] fn only_closed_operations_fit_the_native_budget() {
        assert!(native_request(json!({"operation":"catalog"}),true).is_ok());
        assert!(native_request(json!({"operation":"shell","command":"ignored"}),true).is_err());
        assert_eq!(native_request(json!({"operation":"set-value","value":"x".repeat(MAX_REQUEST)}),false),Err("request-too-large"));
    }
    #[test] fn capture_and_click_are_agent_only_and_keep_request_identity() {
        for operation in ["capture", "click"] {
            let input = json!({"operation":operation,"requestId":"request-1","x":12,"y":34});
            let parsed: Value = serde_json::from_slice(&native_request(input.clone(),false).unwrap()).unwrap();
            assert_eq!(parsed["channel"],"agent"); assert_eq!(parsed["op"],operation);
            assert_eq!(parsed["requestId"],"request-1");
            assert_eq!(native_request(input,true),Err("operation-not-allowed"));
        }
    }
    /// The TypeScript adapter's request shapes (tests/computer-use-control-hooks.test.ts) come out of this bridge as
    /// exactly the samples AgentsToZ Control decodes, capture and click included; what a channel may not send stays out.
    #[test] fn the_shared_contract_samples_are_exactly_what_the_bridge_sends() {
        let contract: Value = serde_json::from_str(include_str!("../../native/computer-use/Tests/ControlContract/requests.json")).unwrap();
        for (channel, management) in [("agent", false), ("management", true)] {
            let allowed = if management { MANAGEMENT_OPERATIONS } else { AGENT_OPERATIONS };
            for (op, sample) in contract["valid"][channel].as_object().unwrap() {
                let mut input = sample.as_object().unwrap().clone();
                for key in ["v", "channel", "op"] { input.remove(key); }
                input.insert("operation".into(), json!(op));
                match native_request(Value::Object(input), management) {
                    Ok(bytes) => { assert!(allowed.contains(&op.as_str())); assert_eq!(&serde_json::from_slice::<Value>(&bytes).unwrap(), sample, "{channel} {op}"); }
                    Err(code) => { assert_eq!((code, allowed.contains(&op.as_str())), ("operation-not-allowed", false), "{channel} {op}"); }
                }
            }
        }
        for op in ["capture", "click"] {
            assert!(AGENT_OPERATIONS.contains(&op) && contract["valid"]["agent"].get(op).is_some());
            assert!(!MANAGEMENT_OPERATIONS.contains(&op) && contract["valid"]["management"].get(op).is_none());
        }
        // Only the Rust teardown sends disconnect-owner; the sidecar's agent channel never can.
        assert!(!AGENT_OPERATIONS.contains(&"disconnect-owner"));
    }
    #[test] fn a_test_binary_has_no_signed_application_authority() {
        let response=request(json!({"operation":"status"}),false);
        assert_eq!(response["success"],false);assert_eq!(response["notDispatched"],true);
    }
}
