//! The receiving (host) side of community protocol 6 (`CommunityScreenHostHandshake`, `CommunityScreenPending`).
//!
//! hello  = LP[tag, targetDeviceId, channelId, clientConnId, controller credential, use session | "", nonce32, eph65, control]
//! answer = LP[header, hostSignature, hostConfirmation], header = LP[tag, own credential, nonce32, eph65, hostConnId, sha256(hello)]
//! finish = LP[tag, controllerSignature, controllerConfirmation]
//!
//! The host key signs; the controller's operation key (desktop) or its RAM use-session key (mobile) signs the finish.

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use p256::ecdsa::VerifyingKey;
use p256::SecretKey;

use crate::access::{desktop_trust, verify, AccessError, Authority, Authorization, DeviceKind, Envelope, Reply, Signer, UseSession};
use crate::channel::{Role, SecureChannel};
use crate::client::HandshakeFailure;
use crate::handshake::*;
use crate::value::{b64, is_id, key, random_bytes};
use crate::{length_prefixed, sha256, COMMUNITY_VERSION};

/// The ids protocol 6 binds into both signatures. The relay supplies them; only the handshake makes them true.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Binding {
    pub channel_id: String,
    pub client_connection_id: String,
    pub host_connection_id: String,
}

impl Binding {
    pub fn new(channel_id: &str, client_connection_id: &str, host_connection_id: &str) -> Result<Self, HandshakeFailure> {
        if ![channel_id, client_connection_id, host_connection_id].iter().all(|v| is_id(v)) {
            return Err(HandshakeFailure::Malformed);
        }
        Ok(Binding { channel_id: channel_id.into(), client_connection_id: client_connection_id.into(), host_connection_id: host_connection_id.into() })
    }
}

/// What one admitted controller may do here (`CommunityScreenAdmission`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostAdmission {
    pub controller: Authorization,
    pub receiver: Authorization,
    pub use_session: Option<UseSession>,
    pub binding: Binding,
    /// Requested control, the controller's (or its use session's) `screen.control` and this host's `screen.receive.control`.
    pub can_control: bool,
    /// Both ends are desktops with `screen.desktop-trust` (`CommunityDesktopScreenTrust`). A desktop controller is
    /// given input only under it (2026-11-08 decision, and the Mac's `ReleaseGate.controlOpen`).
    pub desktop_trust: bool,
}

impl HostAdmission {
    pub fn is_mobile(&self) -> bool {
        self.controller.device_kind == DeviceKind::Mobile
    }
    pub fn expires_at(&self) -> u64 {
        self.controller.expires_at.min(self.receiver.expires_at).min(self.use_session.as_ref().map_or(u64::MAX, |s| s.expires_at))
    }
}

/// Nonces seen in recent hellos; a repeat is refused (`NonceReplayCache`).
pub struct NonceCache {
    seen: Mutex<(HashMap<[u8; 32], Instant>, VecDeque<[u8; 32]>)>,
    lifetime: Duration,
    capacity: usize,
}

impl Default for NonceCache {
    fn default() -> Self {
        NonceCache { seen: Mutex::new((HashMap::new(), VecDeque::new())), lifetime: Duration::from_secs(600), capacity: 4096 }
    }
}

impl NonceCache {
    /// False when the nonce was seen and has not yet aged out, or the cache is full of live nonces.
    pub fn insert(&self, nonce: &[u8]) -> bool {
        let Ok(nonce) = <[u8; 32]>::try_from(nonce) else { return false };
        let mut guard = self.seen.lock().unwrap_or_else(|e| e.into_inner());
        let (map, order) = &mut *guard;
        let now = Instant::now();
        while let Some(old) = order.front().copied() {
            if map.get(&old).is_some_and(|at| now.duration_since(*at) >= self.lifetime) {
                map.remove(&old);
                order.pop_front();
            } else {
                break;
            }
        }
        if map.contains_key(&nonce) || map.len() >= self.capacity {
            return false;
        }
        map.insert(nonce, now);
        order.push_back(nonce);
        true
    }
}

fn credential(bytes: &[u8], authority: &Authority, now_ms: u64) -> Result<Authorization, HandshakeFailure> {
    let envelope = Envelope::from_json(bytes)?;
    Ok(Reply::verify(&envelope, authority, None, now_ms)?.authorization(authority, now_ms)?)
}

fn use_session(bytes: &[u8], controller: &Authorization, authority: &Authority, now_ms: u64) -> Result<Option<UseSession>, HandshakeFailure> {
    if controller.device_kind == DeviceKind::Desktop {
        return if bytes.is_empty() { Ok(None) } else { Err(HandshakeFailure::Malformed) };
    }
    let envelope = Envelope::from_json(bytes)?;
    Ok(Some(Reply::verify(&envelope, authority, None, now_ms)?.session(controller, now_ms)?))
}

fn text(bytes: &[u8]) -> Result<&str, HandshakeFailure> {
    std::str::from_utf8(bytes).map_err(|_| HandshakeFailure::Malformed)
}

/// `CommonScreenWire.admission`.
fn admission(controller: Authorization, receiver: Authorization, session: Option<UseSession>, binding: Binding, requested_control: bool) -> Result<HostAdmission, HandshakeFailure> {
    let (c, h) = (&controller, &receiver);
    let scopes: &[String] = session.as_ref().map_or(&c.capabilities, |s| &s.capabilities);
    let scoped = |cap: &str| scopes.iter().any(|s| s == cap);
    if c.community_id != h.community_id
        || c.profile_id != h.profile_id
        || c.device_id == h.device_id
        || h.device_kind != DeviceKind::Desktop
        || !h.has("screen.receive.view")
        || !scoped("screen.view")
    {
        return Err(AccessError::WrongCommunity.into());
    }
    let trust = desktop_trust(c, h);
    let can_control = requested_control && scoped("screen.control") && h.has("screen.receive.control");
    Ok(HostAdmission { desktop_trust: trust, can_control, controller, receiver, use_session: session, binding })
}

/// Checks a controller against this host's current issuer state before the answer is signed
/// (`ScreenCommunityBroker.admitted`). An error refuses the hello; nothing is signed.
pub type Admits<'a> = &'a dyn Fn(&Authorization, Option<&UseSession>) -> Result<(), AccessError>;

pub struct HostHandshake<'a> {
    authority: &'a Authority,
    own: &'a Authorization,
    signer: &'a dyn Signer,
    replay: &'a NonceCache,
}

impl<'a> HostHandshake<'a> {
    pub fn new(authority: &'a Authority, own: &'a Authorization, signer: &'a dyn Signer, replay: &'a NonceCache) -> Result<Self, HandshakeFailure> {
        if own.device_kind != DeviceKind::Desktop || own.host_public_key != b64(&signer.public_key()) {
            return Err(AccessError::WrongCommunity.into());
        }
        Ok(HostHandshake { authority, own, signer, replay })
    }

    pub fn respond(&self, hello: &[u8], binding: Binding, admits: Admits<'_>, now_ms: u64) -> Result<(Vec<u8>, Pending), HandshakeFailure> {
        self.respond_with(hello, binding, admits, now_ms, random_secret(), random_bytes::<32>())
    }

    pub fn respond_with(
        &self,
        hello: &[u8],
        binding: Binding,
        admits: Admits<'_>,
        now_ms: u64,
        ephemeral: SecretKey,
        nonce: [u8; NONCE_SIZE],
    ) -> Result<(Vec<u8>, Pending), HandshakeFailure> {
        if hello.len() > MAX_FRAME {
            return Err(HandshakeFailure::Malformed);
        }
        let f = length_prefixed::decode(hello, 9).map_err(|_| HandshakeFailure::Malformed)?;
        if f[0] != HELLO_TAG.as_bytes() {
            return Err(HandshakeFailure::Malformed);
        }
        let own_json = self.own.envelope.to_json();
        let receiver = credential(&own_json, self.authority, now_ms)?;
        if receiver != *self.own
            || text(&f[1])? != receiver.device_id
            || text(&f[2])? != binding.channel_id
            || text(&f[3])? != binding.client_connection_id
            || f[6].len() != NONCE_SIZE
            || f[7].len() != EPHEMERAL_SIZE
            || f[8].len() != 1
            || f[8][0] > 1
        {
            return Err(HandshakeFailure::Malformed);
        }
        let controller = credential(&f[4], self.authority, now_ms)?;
        let session = use_session(&f[5], &controller, self.authority, now_ms)?;
        let admission = admission(controller, receiver, session, binding, f[8][0] == 1)?;
        admits(&admission.controller, admission.use_session.as_ref())?;
        if !self.replay.insert(&f[6]) {
            return Err(HandshakeFailure::Malformed);
        }
        let peer = ephemeral_public_key(&f[7]).map_err(|_| HandshakeFailure::Malformed)?;
        let labels = Labels::new(COMMUNITY_VERSION);
        let header = length_prefixed::encode(&[
            ANSWER_TAG.as_bytes(),
            &own_json,
            &nonce,
            &x963(&ephemeral.public_key()),
            admission.binding.host_connection_id.as_bytes(),
            &sha256(hello),
        ]);
        let hash = transcript_hash(hello, &header);
        let keys = SessionKeys::derive(&shared_secret(&ephemeral, &peer), &hash, &labels);
        let proof = self.signer.sign(&[labels.mac_signature.as_slice(), &hash].concat())?;
        let answer = length_prefixed::encode(&[header.as_slice(), &proof, &confirmation(&keys.mac_confirm, &hash, &proof)]);
        let controller_key = key(admission.use_session.as_ref().map_or(&admission.controller.public_key, |s| &s.public_key))?;
        Ok((answer, Pending { admission, key: controller_key, hash, keys }))
    }
}

fn random_secret() -> SecretKey {
    loop {
        if let Ok(key) = SecretKey::from_slice(&random_bytes::<32>()) {
            return key;
        }
    }
}

/// An answered hello waiting for the controller's finish. Used once.
pub struct Pending {
    pub admission: HostAdmission,
    key: VerifyingKey,
    hash: [u8; 32],
    keys: SessionKeys,
}

impl Pending {
    pub fn confirm(self, finish: &[u8], now_ms: u64) -> Result<(SecureChannel, HostAdmission), HandshakeFailure> {
        if self.admission.expires_at() <= now_ms {
            return Err(AccessError::Expired.into());
        }
        if finish.len() > MAX_FRAME {
            return Err(HandshakeFailure::Malformed);
        }
        let f = length_prefixed::decode(finish, 3).map_err(|_| HandshakeFailure::Malformed)?;
        if f[0] != FINISH_TAG.as_bytes() {
            return Err(HandshakeFailure::Malformed);
        }
        let labels = Labels::new(COMMUNITY_VERSION);
        if !verify(&self.key, &[labels.device_signature.as_slice(), &self.hash].concat(), &f[1]) {
            return Err(HandshakeFailure::BadSignature);
        }
        if !confirmation_is_valid(&f[2], &self.keys.device_confirm, &self.hash, &f[1]) {
            return Err(HandshakeFailure::BadConfirmation);
        }
        let channel = SecureChannel::new(Role::Mac, &self.keys.mac_to_device, &self.keys.device_to_mac, COMMUNITY_VERSION);
        Ok((channel, self.admission))
    }
}
