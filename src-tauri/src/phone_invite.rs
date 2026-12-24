//! A short-lived rendezvous between one Screen window and a phone already authorized in a Workroom.
//! The primary sidecar supplies the channel and checks its live grant. Screen supplies the displayed
//! invitation and verifies the phone signature itself. This module issues no enrollment or grant.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

const TTL: Duration = Duration::from_secs(120);
const LIVE_LIMIT: usize = 16;
// Keep spent identifiers for this primary link's lifetime. A delayed retry cannot open a new window
// after expiry. On saturation new transactions fail closed; a new sidecar starts a new authority.
const HISTORY_LIMIT: usize = 1024;
pub(crate) const CURRENT_PATH: &str = "/api/native/phone-invite-current";
pub(crate) fn current_reply(reply: &Value) -> bool {
    reply == &json!({"status":200,"body":{"current":true}})
}
type ScreenPeer = [u8; 32]; // kernel audit token, never a request field

#[derive(PartialEq, Eq, Clone)]
struct Scope {
    screen_fingerprint: String,
    profile_id: String,
    anchor_digest: String,
}

#[derive(PartialEq, Eq, Clone)]
struct Binding {
    record: String,
    public_key: String,
    signature: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Current<'a> {
    channel: &'a str,
    invite_binding: &'a str,
    record_hash: &'a str,
    device_public_key: &'a str,
}

// Screen and the primary use flat string-only requests. Preserve duplicate detection before
// serde_json::Value could collapse a repeated binding field. Existing unrelated frame shapes stay unchanged.
struct FlatRequest(Value);
impl<'de> Deserialize<'de> for FlatRequest {
    fn deserialize<D: serde::Deserializer<'de>>(decoder: D) -> Result<Self, D::Error> {
        struct FlatVisitor;
        impl<'de> serde::de::Visitor<'de> for FlatVisitor {
            type Value = FlatRequest;
            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("unique text fields")
            }
            fn visit_map<M: serde::de::MapAccess<'de>>(
                self,
                mut m: M,
            ) -> Result<Self::Value, M::Error> {
                let mut object = serde_json::Map::new();
                while let Some((k, v)) = m.next_entry::<String, String>()? {
                    if object.len() >= 9 || object.insert(k, Value::String(v)).is_some() {
                        return Err(serde::de::Error::custom("duplicate or excess field"));
                    }
                }
                Ok(FlatRequest(Value::Object(object)))
            }
        }
        decoder.deserialize_map(FlatVisitor)
    }
}
pub(crate) fn primary_frame_is_unambiguous(body: &[u8]) -> bool {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Frame {
        #[serde(rename = "version")]
        _version: u8,
        #[serde(rename = "id")]
        _id: String,
        #[serde(rename = "request")]
        _request: FlatRequest,
    }
    body.len() <= 1400 && serde_json::from_slice::<Frame>(body).is_ok()
}
pub(crate) fn primary_operation(v: &Value) -> bool {
    matches!(
        v.get("operation").and_then(Value::as_str),
        Some("community-invite-ready" | "community-invite-bind" | "community-invite-cancel")
    )
}

fn hex(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn b64(s: &str, len: usize) -> bool {
    fn digit(b: u8) -> Option<u8> {
        match b {
            b'A'..=b'Z' => Some(b - b'A'),
            b'a'..=b'z' => Some(b - b'a' + 26),
            b'0'..=b'9' => Some(b - b'0' + 52),
            b'-' => Some(62),
            b'_' => Some(63),
            _ => None,
        }
    }
    s.len() == len
        && s.bytes().all(|b| digit(b).is_some())
        && s.bytes()
            .last()
            .and_then(digit)
            .map_or(false, |v| match len % 4 {
                2 => v & 15 == 0,
                3 => v & 3 == 0,
                0 => true,
                _ => false,
            })
}
fn point(s: &str) -> bool {
    b64(s, 87) && s.as_bytes()[0] == b'B' && (b'A'..=b'P').contains(&s.as_bytes()[1])
}
fn scope(v: &Value) -> Option<Scope> {
    let text = |k: &str| v.get(k)?.as_str().map(str::to_owned);
    let result = Scope {
        screen_fingerprint: text("screenFingerprint")?,
        profile_id: text("profileId")?,
        anchor_digest: text("anchorDigest")?,
    };
    (hex(&result.screen_fingerprint)
        && crate::is_lower_uuid(&result.profile_id)
        && hex(&result.anchor_digest))
    .then_some(result)
}
fn field<'a>(v: &'a Value, k: &str, valid: fn(&str) -> bool) -> Option<&'a str> {
    v.get(k)?.as_str().filter(|s| valid(s))
}
fn count(v: &Value, n: usize) -> bool {
    v.as_object().map(|m| m.len()) == Some(n)
}
fn signature(s: &str) -> bool {
    b64(s, 86)
}

struct Opening {
    channel: String,
    scope: Scope,
    id: String,
    peer: ScreenPeer,
    until: Instant,
    attempt: Arc<()>,
}
struct Invite {
    // A pending/repeated open cannot be used until the private sidecar has confirmed its live scope.
    opening: Option<Arc<()>>,
    id: String,
    peer: ScreenPeer,
    binding: Option<Binding>,
}
struct Slot {
    channel: String,
    scope: Scope,
    until: Instant,
    invite: Option<Invite>,
}
#[derive(Default)]
struct Ledger {
    active: Vec<Slot>,
    used_channels: HashSet<String>,
    used_invites: HashMap<String, ScreenPeer>,
}
impl Ledger {
    fn expire(&mut self, t: Instant) {
        self.active.retain(|v| v.until > t);
    }
    fn ready(&mut self, channel: &str, scope: Scope, t: Instant) -> bool {
        self.expire(t);
        if let Some(existing) = self.active.iter().find(|v| v.channel == channel) {
            return existing.scope == scope;
        }
        if self.active.len() >= LIVE_LIMIT
            || self.used_channels.len() >= HISTORY_LIMIT
            || !self.used_channels.insert(channel.into())
        {
            return false;
        }
        if self.active.iter().any(|s| s.scope == scope) {
            // Ambiguous live Workrooms must not leave a previous selection usable after either disconnects.
            self.active.retain(|s| s.scope != scope);
            return false;
        }
        self.active.push(Slot {
            channel: channel.into(),
            scope,
            until: t + TTL,
            invite: None,
        });
        true
    }
    fn reserve(
        &mut self,
        id: &str,
        scope: &Scope,
        peer: ScreenPeer,
        t: Instant,
    ) -> Option<Opening> {
        self.expire(t);
        if self.active.iter().any(|s| {
            s.invite
                .as_ref()
                .is_some_and(|i| &s.scope != scope || i.id != id || i.peer != peer)
        }) {
            return None;
        }
        // ready() permanently cancels competing live slots for the same scope.
        let slot = self.active.iter_mut().find(|s| &s.scope == scope)?;
        if slot.invite.is_none() {
            if self.used_invites.len() >= HISTORY_LIMIT || self.used_invites.contains_key(id) {
                return None;
            }
            self.used_invites.insert(id.into(), peer);
            slot.invite = Some(Invite {
                id: id.into(),
                peer,
                opening: None,
                binding: None,
            });
        }
        let attempt = Arc::new(());
        slot.invite.as_mut()?.opening = Some(attempt.clone());
        Some(Opening {
            channel: slot.channel.clone(),
            scope: slot.scope.clone(),
            id: id.into(),
            peer,
            until: slot.until,
            attempt,
        })
    }
    fn confirm(&mut self, proof: &Opening, fresh: bool, t: Instant) -> bool {
        self.expire(t);
        let Some(invite) = self
            .active
            .iter_mut()
            .find(|s| {
                s.channel == proof.channel && s.scope == proof.scope && s.until == proof.until
            })
            .and_then(|s| s.invite.as_mut())
            .filter(|i| {
                i.id == proof.id
                    && i.peer == proof.peer
                    && i.opening
                        .as_ref()
                        .is_some_and(|attempt| Arc::ptr_eq(attempt, &proof.attempt))
            })
        else {
            return false;
        };
        if !fresh {
            self.close(&proof.id, proof.peer);
            return false;
        }
        invite.opening = None;
        true
    }
    fn bind(
        &mut self,
        channel: &str,
        scope: &Scope,
        id: &str,
        binding: Binding,
        t: Instant,
    ) -> bool {
        self.expire(t);
        if self.active.iter().filter(|s| &s.scope == scope).count() != 1 {
            return false;
        }
        let Some(slot) = self
            .active
            .iter_mut()
            .find(|s| s.channel == channel && &s.scope == scope)
        else {
            return false;
        };
        let Some(invite) = slot
            .invite
            .as_mut()
            .filter(|i| i.id == id && i.opening.is_none())
        else {
            return false;
        };
        if let Some(first) = &invite.binding {
            return first == &binding;
        }
        invite.binding = Some(binding);
        true
    }
    fn pending(
        &mut self,
        id: &str,
        record: &str,
        key: &str,
        peer: ScreenPeer,
        t: Instant,
    ) -> Option<Pending> {
        self.expire(t);
        let s = self.active.iter().find(|s| {
            s.invite
                .as_ref()
                .is_some_and(|i| i.id == id && i.peer == peer)
        })?;
        if self
            .active
            .iter()
            .filter(|other| other.scope == s.scope)
            .count()
            != 1
        {
            return None;
        }
        let b = s
            .invite
            .as_ref()
            .filter(|i| i.opening.is_none())?
            .binding
            .as_ref()?;
        if b.record != record || b.public_key != key {
            return None;
        }
        Some(Pending {
            channel: s.channel.clone(),
            id: id.into(),
            peer,
            binding: b.clone(),
            until: s.until,
        })
    }
    fn finish(&mut self, proof: &Pending, consume: bool, t: Instant) -> Option<String> {
        let current = self.pending(
            &proof.id,
            &proof.binding.record,
            &proof.binding.public_key,
            proof.peer,
            t,
        )?;
        if &current != proof {
            return None;
        }
        if consume {
            self.active.retain(|s| s.channel != proof.channel);
        }
        Some(current.binding.signature)
    }
    fn cancel(&mut self, channel: &str) -> bool {
        self.active.retain(|s| s.channel != channel);
        self.used_channels.contains(channel)
    }
    fn close(&mut self, id: &str, peer: ScreenPeer) -> bool {
        if self.used_invites.get(id) != Some(&peer) {
            return false;
        }
        self.active.retain(|s| {
            !s.invite
                .as_ref()
                .is_some_and(|i| i.id == id && i.peer == peer)
        });
        true
    }
}

#[derive(Clone, PartialEq, Eq)]
struct Pending {
    channel: String,
    id: String,
    peer: ScreenPeer,
    binding: Binding,
    until: Instant,
}

#[derive(Default)]
struct Book {
    // The private link owner is a unique allocation. A retiring old link cannot clear its replacement.
    owner: Option<std::sync::Arc<str>>,
    ledger: Ledger,
}
fn book() -> MutexGuard<'static, Book> {
    static BOOK: OnceLock<Mutex<Book>> = OnceLock::new();
    BOOK.get_or_init(|| Mutex::new(Book::default()))
        .lock()
        .unwrap_or_else(|err| {
            let mut guard = err.into_inner();
            *guard = Book::default();
            guard
        })
}

pub(crate) struct Primary {
    owner: std::sync::Arc<str>,
}
impl Primary {
    pub(crate) fn new(capability: &str) -> Self {
        let owner = std::sync::Arc::<str>::from(capability);
        *book() = Book {
            owner: Some(owner.clone()),
            ledger: Ledger::default(),
        };
        Self { owner }
    }
    pub(crate) fn request(&self, v: &Value) -> Option<Value> {
        let op = v.get("operation")?.as_str()?;
        if !matches!(
            op,
            "community-invite-ready" | "community-invite-bind" | "community-invite-cancel"
        ) {
            return None;
        }
        let mut b = book();
        let ok = b
            .owner
            .as_ref()
            .is_some_and(|id| std::sync::Arc::ptr_eq(id, &self.owner))
            && Self::apply(&mut b.ledger, op, v, Instant::now()).unwrap_or(false);
        Some(json!({"success":ok}))
    }
    fn apply(ledger: &mut Ledger, op: &str, v: &Value, t: Instant) -> Option<bool> {
        let channel = field(v, "channel", hex)?;
        match op {
            "community-invite-ready" if count(v, 5) => Some(ledger.ready(channel, scope(v)?, t)),
            "community-invite-bind" if count(v, 9) => Some(ledger.bind(
                channel,
                &scope(v)?,
                field(v, "inviteBinding", hex)?,
                Binding {
                    record: field(v, "recordHash", hex)?.into(),
                    public_key: field(v, "devicePublicKey", point)?.into(),
                    signature: field(v, "deviceSignature", signature)?.into(),
                },
                t,
            )),
            "community-invite-cancel" if count(v, 2) => Some(ledger.cancel(channel)),
            _ => None,
        }
    }
}
impl Drop for Primary {
    fn drop(&mut self) {
        let mut b = book();
        if b.owner
            .as_ref()
            .is_some_and(|id| std::sync::Arc::ptr_eq(id, &self.owner))
        {
            *b = Book::default();
        }
    }
}

struct PreparedOpen {
    owner: Arc<str>,
    opening: Opening,
}
fn prepare_open(v: &Value, peer: ScreenPeer) -> Option<PreparedOpen> {
    if v.get("operation")?.as_str()? != "phone-invite-open" || !count(v, 5) {
        return None;
    }
    let mut b = book();
    let owner = b.owner.clone()?;
    let opening = b.ledger.reserve(
        field(v, "inviteBinding", hex)?,
        &scope(v)?,
        peer,
        Instant::now(),
    )?;
    Some(PreparedOpen { owner, opening })
}
fn finish_open(proof: PreparedOpen, current: impl FnOnce(&str, Value) -> bool) -> bool {
    let opening = proof.opening;
    let scope = &opening.scope;
    let fresh = current(
        &proof.owner,
        json!({
            "phase":"ready", "channel":opening.channel, "screenFingerprint":scope.screen_fingerprint,
            "profileId":scope.profile_id, "anchorDigest":scope.anchor_digest
        }),
    );
    let mut b = book();
    b.owner
        .as_ref()
        .is_some_and(|owner| Arc::ptr_eq(owner, &proof.owner))
        && b.ledger.confirm(&opening, fresh, Instant::now())
}

fn screen_request(
    v: &Value,
    peer: ScreenPeer,
    current: impl FnOnce(&str, Value) -> bool,
) -> Option<Value> {
    let id = field(v, "inviteBinding", hex)?;
    let operation = v.get("operation")?.as_str()?;
    let mut b = book();
    let owner = b.owner.clone()?;
    match operation {
        "phone-invite-close" if count(v, 2) => Some(json!({"ok":b.ledger.close(id,peer)})),
        "phone-invite-check" | "phone-invite-consume" if count(v, 4) => {
            let proof = b.ledger.pending(
                id,
                field(v, "recordHash", hex)?,
                field(v, "devicePublicKey", point)?,
                peer,
                Instant::now(),
            )?;
            // Never hold the book while the app rechecks the original Workroom grant and connection.
            drop(b);
            let payload = serde_json::to_value(Current {
                channel: &proof.channel,
                invite_binding: id,
                record_hash: &proof.binding.record,
                device_public_key: &proof.binding.public_key,
            })
            .ok()?;
            if !current(&owner, payload) {
                return None;
            }
            let mut b = book();
            if !b
                .owner
                .as_ref()
                .is_some_and(|id| std::sync::Arc::ptr_eq(id, &owner))
            {
                return None;
            }
            let sig =
                b.ledger
                    .finish(&proof, operation == "phone-invite-consume", Instant::now())?;
            Some(json!({"ok":true,"deviceSignature":sig}))
        }
        _ => None,
    }
}

// The signed Screen listener reserves synchronously before it can accept the next socket. A close
// arriving even before the worker starts will therefore invalidate this particular reservation.
#[cfg(target_os = "macos")]
#[no_mangle]
pub unsafe extern "C" fn agentstoz_phone_invite_prepare_open(
    request: *const u8,
    length: usize,
    peer: *const u8,
    peer_len: usize,
) -> *mut std::ffi::c_void {
    if request.is_null() || peer.is_null() || !(2..=1024).contains(&length) || peer_len != 32 {
        return std::ptr::null_mut();
    }
    let bytes = unsafe { std::slice::from_raw_parts(request, length) };
    let mut token = [0; 32];
    token.copy_from_slice(unsafe { std::slice::from_raw_parts(peer, peer_len) });
    serde_json::from_slice::<FlatRequest>(bytes)
        .ok()
        .and_then(|v| prepare_open(&v.0, token))
        .map_or(std::ptr::null_mut(), |proof| {
            Box::into_raw(Box::new(proof)).cast()
        })
}
#[cfg(target_os = "macos")]
#[no_mangle]
pub unsafe extern "C" fn agentstoz_phone_invite_finish_open(raw: *mut std::ffi::c_void) -> i32 {
    if raw.is_null() {
        return 0;
    }
    // The listener hands its opaque one-use allocation to exactly one bounded worker.
    let proof = unsafe { Box::from_raw(raw.cast::<PreparedOpen>()) };
    i32::from(finish_open(*proof, crate::phone_invite_context_current))
}

/// Called only through the peer-checked Screen branch of the native Unix listener.
#[cfg(target_os = "macos")]
#[no_mangle]
pub unsafe extern "C" fn agentstoz_phone_invite_screen(
    request: *const u8,
    length: usize,
    peer: *const u8,
    peer_len: usize,
    response: *mut u8,
    capacity: usize,
    written: *mut usize,
) -> i32 {
    if request.is_null()
        || peer.is_null()
        || response.is_null()
        || written.is_null()
        || !(2..=1024).contains(&length)
        || peer_len != 32
    {
        return -1;
    }
    let mut token = [0; 32];
    token.copy_from_slice(unsafe { std::slice::from_raw_parts(peer, peer_len) });
    let result = serde_json::from_slice::<FlatRequest>(unsafe {
        std::slice::from_raw_parts(request, length)
    })
    .ok()
    .and_then(|v| screen_request(&v.0, token, crate::phone_invite_context_current))
    .unwrap_or_else(|| json!({"ok":false}));
    let Ok(bytes) = serde_json::to_vec(&result) else {
        return -1;
    };
    if bytes.len() > capacity {
        return -1;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), response, bytes.len());
        *written = bytes.len();
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    fn scope() -> Scope {
        Scope {
            profile_id: "11111111-1111-4111-8111-111111111111".into(),
            anchor_digest: "a".repeat(64),
            screen_fingerprint: "b".repeat(64),
        }
    }
    fn key() -> String {
        format!("BA{}", "A".repeat(85))
    }
    fn binding() -> Binding {
        Binding {
            record: "d".repeat(64),
            public_key: key(),
            signature: "A".repeat(86),
        }
    }
    fn confirmed(l: &mut Ledger, id: &str, scope: &Scope, peer: ScreenPeer, t: Instant) -> bool {
        l.reserve(id, scope, peer, t)
            .is_some_and(|opening| l.confirm(&opening, true, t))
    }
    #[test]
    fn deadline_begins_at_ready_and_readiness_or_bind_retries_never_extend_it() {
        let t = Instant::now();
        let end = t + TTL;
        let mut l = Ledger::default();
        assert!(l.ready("channel", scope(), t));
        assert!(l.ready("channel", scope(), end - Duration::from_secs(1)));
        assert!(confirmed(
            &mut l,
            "invite",
            &scope(),
            [7; 32],
            end - Duration::from_millis(800)
        ));
        assert!(l.bind(
            "channel",
            &scope(),
            "invite",
            binding(),
            end - Duration::from_millis(500)
        ));
        let p = l
            .pending(
                "invite",
                &binding().record,
                &key(),
                [7; 32],
                end - Duration::from_millis(1),
            )
            .unwrap();
        assert_eq!(l.finish(&p, true, end), None);
        assert!(!l.ready("channel", scope(), end));
    }
    #[test]
    fn readiness_cannot_outlive_its_original_channel_deadline_or_revocation() {
        let t = Instant::now();
        let mut ledger = Ledger::default();
        assert!(ledger.ready("a", scope(), t));
        let opening = ledger.reserve("qa", &scope(), [1; 32], t).unwrap();
        assert!(!ledger.confirm(&opening, true, t + TTL));
        assert!(!ledger.ready("a", scope(), t + TTL));
        assert!(ledger.ready("b", scope(), t + TTL));
        let new = ledger.reserve("qb", &scope(), [1; 32], t + TTL).unwrap();
        assert!(ledger.cancel("b"));
        assert!(!ledger.confirm(&new, true, t + TTL));
    }
    #[test]
    fn ambiguous_workrooms_invalidate_the_existing_binding_including_inflight_checks() {
        let t = Instant::now();
        let mut l = Ledger::default();
        assert!(l.ready("one", scope(), t));
        assert!(confirmed(&mut l, "qr", &scope(), [7; 32], t));
        assert!(l.bind("one", &scope(), "qr", binding(), t));
        let p = l
            .pending("qr", &binding().record, &key(), [7; 32], t)
            .unwrap();
        assert!(!l.ready("two", scope(), t));
        assert!(l.finish(&p, true, t).is_none());
        assert!(!l.ready("one", scope(), t));
        assert!(!l.ready("two", scope(), t));
    }
    #[test]
    fn requests_reject_ambiguous_fields_and_noncanonical_proofs() {
        assert!(serde_json::from_str::<FlatRequest>(
            r#"{"operation":"phone-invite-close","inviteBinding":"a","inviteBinding":"b"}"#
        )
        .is_err());
        assert!(!primary_frame_is_unambiguous(br#"{"version":1,"id":"first","id":"second","request":{"operation":"community-invite-cancel"}}"#));
        assert!(point(&key()));
        assert!(!point(&format!("AA{}", "A".repeat(85))));
        assert!(!point(&format!("BA{}B", "A".repeat(84))));
        assert!(!signature(&format!("{}B", "A".repeat(85))));
        assert!(!crate::is_lower_uuid("11111111111141118111111111111111"));
        assert!(!hex(&"A".repeat(64)));
        assert!(!crate::is_allowed_remote_control_management_route(
            "POST",
            CURRENT_PATH
        ));
    }
    #[test]
    fn primary_and_signed_screen_bind_to_one_actor_and_revalidate_on_each_use() {
        let ready = json!({"operation":"community-invite-ready","channel":"1".repeat(64),"screenFingerprint":scope().screen_fingerprint,"profileId":scope().profile_id,"anchorDigest":scope().anchor_digest});
        let id = "2".repeat(64);
        let b = binding();
        let open = json!({"operation":"phone-invite-open","inviteBinding":id,"screenFingerprint":scope().screen_fingerprint,"profileId":scope().profile_id,"anchorDigest":scope().anchor_digest});
        let mut bind = ready.clone();
        bind["operation"] = json!("community-invite-bind");
        bind["inviteBinding"] = json!(id);
        bind["recordHash"] = json!(b.record);
        bind["devicePublicKey"] = json!(b.public_key);
        bind["deviceSignature"] = json!(b.signature);
        let mut check = json!({"operation":"phone-invite-check","inviteBinding":id,"recordHash":b.record,"devicePublicKey":b.public_key});
        let screen = |v: &Value, p| screen_request(v, p, |_, _| panic!("unexpected current check"));
        let open_on = |p| {
            prepare_open(&open, p).is_some_and(|proof| finish_open(proof, |_, input| {
            assert_eq!(input, json!({"phase":"ready", "channel":ready["channel"],
                "screenFingerprint":ready["screenFingerprint"], "profileId":ready["profileId"], "anchorDigest":ready["anchorDigest"]}));
            true
        }))
        };
        let p = [8; 32];
        let primary = Primary::new("fake-capability");
        assert!(!open_on(p));
        assert_eq!(primary.request(&ready), Some(json!({"success":true})));
        assert!(open_on(p));
        assert!(!open_on([9; 32]));
        assert!(screen(&check, p).is_none());
        let mut wrong = bind.clone();
        wrong["profileId"] = json!("22222222-2222-4222-8222-222222222222");
        assert_eq!(primary.request(&wrong), Some(json!({"success":false})));
        assert_eq!(primary.request(&bind), Some(json!({"success":true})));
        assert_eq!(primary.request(&bind), Some(json!({"success":true})));
        assert!(screen(&check, [9; 32]).is_none());
        assert!(screen_request(&check, p, |_, _| false).is_none());
        let current = |cap: &str, body: Value| {
            assert_eq!(cap, "fake-capability");
            assert_eq!(
                body,
                json!({"channel":"1".repeat(64),"inviteBinding":id,"recordHash":b.record,"devicePublicKey":b.public_key})
            );
            true
        };
        let reply = Some(json!({"ok":true,"deviceSignature":b.signature}));
        assert_eq!(screen_request(&check, p, current), reply);
        assert_eq!(screen_request(&check, p, current), reply);
        check["operation"] = json!("phone-invite-consume");
        assert_eq!(screen_request(&check, p, current), reply);
        assert!(screen(&check, p).is_none());
        assert_eq!(primary.request(&ready), Some(json!({"success":false})));

        let current_link = Primary::new("second-capability");
        drop(primary); // delayed EOF of the old link cannot retire the new owner
        assert_eq!(current_link.request(&ready), Some(json!({"success":true})));
        assert!(open_on(p));
        assert_eq!(current_link.request(&bind), Some(json!({"success":true})));
        assert!(screen_request(&check, p, |_, _| {
            assert_eq!(
                current_link.request(
                    &json!({"operation":"community-invite-cancel","channel":"1".repeat(64)})
                ),
                Some(json!({"success":true}))
            );
            true
        })
        .is_none());
        // Screen close is handled outside the single grant-check worker. A close that arrives
        // while the sidecar is checking the grant must win over a previously prepared consume.
        let last = Primary::new("last-capability");
        assert_eq!(last.request(&ready), Some(json!({"success":true})));
        assert!(open_on(p));
        assert_eq!(last.request(&bind), Some(json!({"success":true})));
        let close = json!({"operation":"phone-invite-close","inviteBinding":id});
        assert_eq!(screen(&close, [0; 32]), Some(json!({"ok":false})));
        assert!(screen_request(&check, p, |_, _| {
            assert_eq!(screen(&close, p), Some(json!({"ok":true})));
            assert_eq!(screen(&close, p), Some(json!({"ok":true})));
            true
        })
        .is_none());
        // An immediate close (even before the dispatched worker actually starts) wins. Binding
        // or checking is closed during the entire readiness query, including repeated opens.
        let latest = Primary::new("renewed-capability");
        assert_eq!(latest.request(&ready), Some(json!({"success":true})));
        let scheduled = prepare_open(&open, p).unwrap();
        assert_eq!(latest.request(&bind), Some(json!({"success":false})));
        assert_eq!(screen(&close, p), Some(json!({"ok":true})));
        assert!(!finish_open(scheduled, |_, _| true));
        assert!(!open_on(p));

        let fresh = Primary::new("current-capability");
        assert_eq!(fresh.request(&ready), Some(json!({"success":true})));
        assert!(open_on(p));
        assert_eq!(fresh.request(&bind), Some(json!({"success":true})));
        let older = prepare_open(&open, p).unwrap();
        let newer = prepare_open(&open, p).unwrap();
        assert!(screen(&check, p).is_none());
        assert!(!finish_open(older, |_, _| true));
        assert!(!finish_open(newer, |_, _| false));
        assert!(screen(&check, p).is_none());
        assert!(!open_on(p));

        let retiring = Primary::new("same-capability");
        assert_eq!(retiring.request(&ready), Some(json!({"success":true})));
        let in_flight = prepare_open(&open, p).unwrap();
        let replacement = Primary::new("same-capability");
        assert_eq!(replacement.request(&ready), Some(json!({"success":true})));
        assert!(!finish_open(in_flight, |_, _| true));
        assert!(open_on(p));
        drop(replacement);
        drop(retiring);
        drop(fresh);
        drop(latest);
        drop(last);
        drop(current_link);
        assert!(!open_on(p));
    }
}
