//! The Viewer (client) side of community protocol 6 (`CommunityScreenClientHandshake`).
//!
//! hello = LP[tag, targetDeviceId, channelId, ownConnectionId, own credential, "" (desktop), nonce32, eph65, control?]
//! answer = LP[header, macSignature, macConfirmation], header = LP[tag, receiver credential, nonce32, eph65, hostConnId, sha256(hello)]
//! finish = LP[tag, deviceSignature, deviceConfirmation]. The receiver's host key signs, the Viewer's operation key signs.

use p256::SecretKey;

use crate::access::{desktop_trust, verify, AccessError, Authority, Authorization, DeviceKind, Envelope, Reply, Signer};
use crate::channel::{Role, SecureChannel};
use crate::handshake::*;
use crate::value::{b64, is_id, key, random_bytes};
use crate::{length_prefixed, sha256, COMMUNITY_VERSION};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HandshakeFailure {
    Malformed,
    BadSignature,
    BadConfirmation,
    Credential(AccessError),
}

impl From<AccessError> for HandshakeFailure {
    fn from(e: AccessError) -> Self {
        HandshakeFailure::Credential(e)
    }
}

/// What the established session may do. Input is sent only when `can_control` (both desktops trusted).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Admission {
    pub receiver: Authorization,
    pub desktop_trust: bool,
    pub can_control: bool,
}

/// A credential carried inside the handshake, re-verified against the build-time issuer.
fn credential(bytes: &[u8], authority: &Authority, now_ms: u64) -> Result<Authorization, HandshakeFailure> {
    let envelope = Envelope::from_json(bytes)?;
    Ok(Reply::verify(&envelope, authority, None, now_ms)?.authorization(authority, now_ms)?)
}

fn random_secret() -> SecretKey {
    loop {
        if let Ok(key) = SecretKey::from_slice(&random_bytes::<32>()) {
            return key;
        }
    }
}

pub struct ClientHandshake {
    own: Authorization,
    target: Authorization,
    ephemeral: SecretKey,
    requested_control: bool,
    pub hello: Vec<u8>,
}

impl ClientHandshake {
    pub fn new(
        authority: &Authority,
        own: &Authorization,
        target: &Authorization,
        signer: &dyn Signer,
        channel_id: &str,
        connection_id: &str,
        requested_control: bool,
        now_ms: u64,
    ) -> Result<Self, HandshakeFailure> {
        Self::with(authority, own, target, signer, channel_id, connection_id, requested_control, now_ms, random_secret(), random_bytes::<32>())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn with(
        authority: &Authority,
        own: &Authorization,
        target: &Authorization,
        signer: &dyn Signer,
        channel_id: &str,
        connection_id: &str,
        requested_control: bool,
        now_ms: u64,
        ephemeral: SecretKey,
        nonce: [u8; NONCE_SIZE],
    ) -> Result<Self, HandshakeFailure> {
        if !is_id(channel_id) || !is_id(connection_id) {
            return Err(HandshakeFailure::Malformed);
        }
        let own_json = own.envelope.to_json();
        let verified = credential(&own_json, authority, now_ms)?;
        if verified != *own
            || own.device_kind != DeviceKind::Desktop
            || !target.is_current(now_ms)
            || target.profile_id != authority.profile_id
            || b64(&signer.public_key()) != own.public_key
        {
            return Err(AccessError::WrongCommunity.into());
        }
        let hello = length_prefixed::encode(&[
            HELLO_TAG.as_bytes(),
            target.device_id.as_bytes(),
            channel_id.as_bytes(),
            connection_id.as_bytes(),
            &own_json,
            b"",
            &nonce,
            &x963(&ephemeral.public_key()),
            &[requested_control as u8],
        ]);
        Ok(ClientHandshake {
            own: verified,
            target: target.clone(),
            ephemeral,
            requested_control,
            hello,
        })
    }

    /// Verifies the receiver's answer and returns the finish message, the device-side channel and the admission.
    pub fn finish(
        self,
        response: &[u8],
        peer_connection_id: &str,
        authority: &Authority,
        signer: &dyn Signer,
        now_ms: u64,
    ) -> Result<(Vec<u8>, SecureChannel, Admission), HandshakeFailure> {
        if response.len() > MAX_FRAME {
            return Err(HandshakeFailure::Malformed);
        }
        let response = length_prefixed::decode(response, 3).map_err(|_| HandshakeFailure::Malformed)?;
        if response[0].len() > MAX_FRAME {
            return Err(HandshakeFailure::Malformed);
        }
        let header = length_prefixed::decode(&response[0], 6).map_err(|_| HandshakeFailure::Malformed)?;
        if header[0] != ANSWER_TAG.as_bytes() {
            return Err(HandshakeFailure::Malformed);
        }
        let receiver = credential(&header[1], authority, now_ms)?;
        let t = &self.target;
        if !self.own.is_current(now_ms)
            || header[2].len() != NONCE_SIZE
            || header[3].len() != EPHEMERAL_SIZE
            || header[5] != sha256(&self.hello)
            || receiver.device_id != t.device_id
            || receiver.enrollment_id != t.enrollment_id
            || receiver.host_public_key != t.host_public_key
            || receiver.revision < t.revision
            || header[4] != peer_connection_id.as_bytes()
            || !is_id(peer_connection_id)
        {
            return Err(HandshakeFailure::BadSignature);
        }
        let (c, h) = (&self.own, &receiver);
        if c.community_id != h.community_id
            || c.profile_id != h.profile_id
            || c.device_id == h.device_id
            || h.device_kind != DeviceKind::Desktop
            || !h.has("screen.receive.view")
            || !c.has("screen.view")
        {
            return Err(AccessError::WrongCommunity.into());
        }
        let trust = desktop_trust(c, h);
        let admission = Admission {
            desktop_trust: trust,
            can_control: trust && self.requested_control && c.has("screen.control") && h.has("screen.receive.control"),
            receiver: receiver.clone(),
        };
        let hash = transcript_hash(&self.hello, &response[0]);
        let labels = Labels::new(COMMUNITY_VERSION);
        let host_key = key(&receiver.host_public_key)?;
        if !verify(&host_key, &[labels.mac_signature.as_slice(), &hash].concat(), &response[1]) {
            return Err(HandshakeFailure::BadSignature);
        }
        let peer = ephemeral_public_key(&header[3]).map_err(|_| HandshakeFailure::Malformed)?;
        let keys = SessionKeys::derive(&shared_secret(&self.ephemeral, &peer), &hash, &labels);
        if !confirmation_is_valid(&response[2], &keys.mac_confirm, &hash, &response[1]) {
            return Err(HandshakeFailure::BadConfirmation);
        }
        let proof = signer.sign(&[labels.device_signature.as_slice(), &hash].concat())?;
        let finish = length_prefixed::encode(&[FINISH_TAG.as_bytes(), &proof, &confirmation(&keys.device_confirm, &hash, &proof)]);
        let channel = SecureChannel::new(Role::Device, &keys.device_to_mac, &keys.mac_to_device, COMMUNITY_VERSION);
        Ok((finish, channel, admission))
    }
}
