//! The key schedule of community protocol 6 (`HandshakeLabels`, `SessionKeys`, `confirmation` in
//! Handshake.swift and `CommonScreenWire.hash` in CommunityScreenHandshake.swift).

use hmac::{Hmac, Mac};
use p256::ecdh::diffie_hellman;
use p256::elliptic_curve::sec1::{FromEncodedPoint, ToEncodedPoint};
use p256::{EncodedPoint, PublicKey, SecretKey};
use sha2::Sha256;

use crate::{label, length_prefixed, sha256, WireError, COMMUNITY_VERSION, PROTOCOL_NAME};

pub const HELLO_TAG: &str = "agentstoz.screen-control/v6/hello";
pub const ANSWER_TAG: &str = "agentstoz.screen-control/v6/answer";
pub const FINISH_TAG: &str = "agentstoz.screen-control/v6/finish";
pub const EPHEMERAL_SIZE: usize = 65;
pub const NONCE_SIZE: usize = 32;
pub const SIGNATURE_SIZE: usize = 64;
/// `CommonScreenWire.maxFrame`.
pub const MAX_FRAME: usize = 24_000;

pub struct Labels {
    pub mac_signature: Vec<u8>,
    pub device_signature: Vec<u8>,
    pub mac_to_device: Vec<u8>,
    pub device_to_mac: Vec<u8>,
    pub mac_confirm: Vec<u8>,
    pub device_confirm: Vec<u8>,
}

impl Labels {
    pub fn new(version: u16) -> Self {
        let base = label(version);
        Labels {
            mac_signature: format!("{base}/mac").into_bytes(),
            device_signature: format!("{base}/device").into_bytes(),
            mac_to_device: format!("{base} mac->device").into_bytes(),
            device_to_mac: format!("{base} device->mac").into_bytes(),
            mac_confirm: format!("{base} confirm mac").into_bytes(),
            device_confirm: format!("{base} confirm device").into_bytes(),
        }
    }
}

/// sha256(LP[name, u16be(6), hello, answer header]).
pub fn transcript_hash(hello: &[u8], answer_header: &[u8]) -> [u8; 32] {
    sha256(&length_prefixed::encode(&[
        PROTOCOL_NAME.as_bytes(),
        &COMMUNITY_VERSION.to_be_bytes(),
        hello,
        answer_header,
    ]))
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub struct SessionKeys {
    pub mac_to_device: [u8; 32],
    pub device_to_mac: [u8; 32],
    pub mac_confirm: [u8; 32],
    pub device_confirm: [u8; 32],
}

impl SessionKeys {
    /// HKDF-SHA256 over the raw ECDH x-coordinate, salted with the transcript hash — CryptoKit's
    /// `SharedSecret.hkdfDerivedSymmetricKey(using:salt:sharedInfo:outputByteCount:)`.
    pub fn derive(shared_secret: &[u8], transcript_hash: &[u8; 32], labels: &Labels) -> Self {
        let hk = hkdf::Hkdf::<Sha256>::new(Some(transcript_hash), shared_secret);
        let derive = |info: &[u8]| {
            let mut out = [0u8; 32];
            hk.expand(info, &mut out).expect("32 bytes is a valid HKDF-SHA256 length");
            out
        };
        SessionKeys {
            mac_to_device: derive(&labels.mac_to_device),
            device_to_mac: derive(&labels.device_to_mac),
            mac_confirm: derive(&labels.mac_confirm),
            device_confirm: derive(&labels.device_confirm),
        }
    }
}

/// An uncompressed (0x04) P-256 point on the curve, as `ephemeralKey(_:)` requires.
pub fn ephemeral_public_key(bytes: &[u8]) -> Result<PublicKey, WireError> {
    if bytes.len() != EPHEMERAL_SIZE || bytes[0] != 0x04 {
        return Err(WireError::Malformed);
    }
    let point = EncodedPoint::from_bytes(bytes).map_err(|_| WireError::Malformed)?;
    Option::from(PublicKey::from_encoded_point(&point)).ok_or(WireError::Malformed)
}

/// X9.63 uncompressed encoding (65 bytes), CryptoKit's `x963Representation`.
pub fn x963(public: &PublicKey) -> Vec<u8> {
    public.to_encoded_point(false).as_bytes().to_vec()
}

/// The raw 32-byte x-coordinate shared secret.
pub fn shared_secret(own: &SecretKey, peer: &PublicKey) -> [u8; 32] {
    let shared = diffie_hellman(own.to_nonzero_scalar(), peer.as_affine());
    (*shared.raw_secret_bytes()).into()
}

/// HMAC-SHA256(key, transcript ‖ raw signature).
pub fn confirmation(key: &[u8; 32], transcript: &[u8; 32], signature: &[u8]) -> [u8; 32] {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("HMAC accepts any key length");
    mac.update(transcript);
    mac.update(signature);
    mac.finalize().into_bytes().into()
}

/// Constant-time check of a peer's confirmation code.
pub fn confirmation_is_valid(code: &[u8], key: &[u8; 32], transcript: &[u8; 32], signature: &[u8]) -> bool {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("HMAC accepts any key length");
    mac.update(transcript);
    mac.update(signature);
    mac.verify_slice(code).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_match_the_swift_strings() {
        let labels = Labels::new(6);
        assert_eq!(labels.mac_signature, b"agentstoz.screen-control/v6/mac");
        assert_eq!(labels.device_signature, b"agentstoz.screen-control/v6/device");
        assert_eq!(labels.mac_to_device, b"agentstoz.screen-control/v6 mac->device");
        assert_eq!(labels.device_to_mac, b"agentstoz.screen-control/v6 device->mac");
        assert_eq!(labels.mac_confirm, b"agentstoz.screen-control/v6 confirm mac");
        assert_eq!(labels.device_confirm, b"agentstoz.screen-control/v6 confirm device");
    }

    #[test]
    fn ephemeral_keys_must_be_uncompressed_points_on_the_curve() {
        let key = SecretKey::from_slice(&[7u8; 32]).unwrap().public_key();
        let bytes = x963(&key);
        assert_eq!(ephemeral_public_key(&bytes).unwrap(), key);
        let compressed = key.to_encoded_point(true);
        assert!(ephemeral_public_key(compressed.as_bytes()).is_err());
        let mut off_curve = bytes.clone();
        off_curve[64] ^= 1;
        assert!(ephemeral_public_key(&off_curve).is_err());
    }

    #[test]
    fn both_ends_derive_the_same_keys_and_confirmations() {
        let client = SecretKey::from_slice(&[1u8; 32]).unwrap();
        let host = SecretKey::from_slice(&[2u8; 32]).unwrap();
        let hash = sha256(b"transcript");
        let labels = Labels::new(6);
        let a = SessionKeys::derive(&shared_secret(&client, &host.public_key()), &hash, &labels);
        let b = SessionKeys::derive(&shared_secret(&host, &client.public_key()), &hash, &labels);
        assert_eq!(a, b);
        let code = confirmation(&a.mac_confirm, &hash, &[9u8; 64]);
        assert!(confirmation_is_valid(&code, &b.mac_confirm, &hash, &[9u8; 64]));
        assert!(!confirmation_is_valid(&code, &b.device_confirm, &hash, &[9u8; 64]));
        assert!(!confirmation_is_valid(&code[..31], &b.mac_confirm, &hash, &[9u8; 64]));
    }
}
