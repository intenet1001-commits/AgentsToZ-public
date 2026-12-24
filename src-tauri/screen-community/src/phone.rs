//! 「iPhone·iPad 직접 등록 · QR」 on this PC: the Mac's QR registration (Registration.swift, RegistrationTransport.swift,
//! RegistrationPrivacyTransport.swift), byte for byte, so the iPhone app registers with this PC unchanged.
//!
//! The QR carries this PC's identity fingerprint (the TPM host key, as the Mac's identity is its community host key), a
//! one-time code ID and a 256-bit secret. The phone proves it saw the QR with HMAC(secret, H(record)) and an App Attest
//! attestation over the record; this PC answers with its key and a signature over H(record); the phone shows six digits
//! only after checking that answer; the person compares them here and approves with Windows Hello (the Mac's Touch ID).
//! The secret is shown on this screen only — never logged, stored or sent.

use std::io::{Read, Write};
use std::time::{Duration, Instant};

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine;
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use sha2::Sha256;

use crate::access::{AccessError, Signer};
use crate::length_prefixed;
use crate::value::random_bytes;
use crate::{label, sha256, PROTOCOL_NAME};

/// Registration (QR, record, acknowledgement, approval) stays at 1 (`ScreenControlProtocol.registrationVersion`).
pub const REGISTRATION_VERSION: u16 = 1;
/// How long one QR may be used (`RegistrationCode.lifetime`).
pub const CODE_LIFETIME: Duration = Duration::from_secs(120);
/// How long the person has to compare the numbers (the Mac's decision task and the phone's `decisionTimeout`).
pub const DECISION_LIFETIME: Duration = Duration::from_secs(180);
/// The whole request must arrive within this (`PreAuthPolicy.deadline`).
pub const REQUEST_DEADLINE: Duration = Duration::from_secs(5);
/// `RegistrationWire.maxFrame`: the attestation object is the largest field, about 5 KB.
pub const MAX_FRAME: usize = 16 * 1024;
/// `RegistrationRecord.maxTextBytes`.
pub const MAX_TEXT_BYTES: usize = 64;
/// `ScreenNearby.serviceType`.
pub const SERVICE_TYPE: &str = "_atzscreen._tcp";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PairError {
    Malformed,
    Expired,
    AlreadyUsed,
    Mismatch,
    InvalidProof,
    UntrustedApp(String),
    /// Refused, or the person declined. Never says why on the wire.
    Refused,
    TimedOut,
    Closed,
    BadFrame,
    Signer(String),
}

impl From<AccessError> for PairError {
    fn from(e: AccessError) -> Self {
        match e {
            AccessError::Signer(c) | AccessError::Service(c) => PairError::Signer(c),
            other => PairError::Signer(format!("{other:?}")),
        }
    }
}

// MARK: - Names

/// `isDisplaySafeName`: non-empty, at most `max_bytes`, NFC, at most 32 visible characters, letters, marks, numbers,
/// punctuation, symbols and plain spaces only. Control, format, separator (other than U+0020), private-use,
/// noncharacter and stand-in (U+FFFC/U+FFFD) code points are refused.
pub fn is_display_safe_name(text: &str, max_bytes: usize) -> bool {
    use unicode_normalization::char::is_combining_mark;
    use unicode_normalization::UnicodeNormalization;
    if text.is_empty() || text.len() > max_bytes {
        return false;
    }
    if text.nfc().collect::<String>() != text {
        return false;
    }
    let visible = text.chars().filter(|c| !is_combining_mark(*c)).count();
    visible <= 32
        && text.chars().all(|c| {
            let v = c as u32;
            c == ' '
                || !(c.is_control()
                    || crate::value::is_format(c)
                    || c.is_whitespace()
                    || matches!(v, 0xE000..=0xF8FF | 0xF0000..=0x10FFFF | 0xFFFC | 0xFFFD | 0xFDD0..=0xFDEF)
                    || v & 0xFFFE == 0xFFFE)
        })
}

/// `ScreenNearby.isValidServiceName`.
pub fn is_service_name(name: &str) -> bool {
    (1..=63).contains(&name.len())
        && !name.starts_with('-')
        && !name.ends_with('-')
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// `RegistrationInvite.isLocalHostName`: `name.local`.
pub fn is_local_host_name(name: &str) -> bool {
    let labels: Vec<&str> = name.split('.').collect();
    name.len() <= 253
        && labels.len() >= 2
        && labels.last() == Some(&"local")
        && labels.iter().all(|l| (1..=63).contains(&l.len()) && !l.starts_with('-') && !l.ends_with('-') && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// `ScreenNearby.screenService(fingerprint:)`.
pub fn screen_service(fingerprint: &[u8; 32]) -> String {
    format!("az-screen-{}", hex(&fingerprint[..12]))
}

/// `ScreenNearby.registrationService(codeID:)`.
pub fn registration_service(code_id: &[u8; 16]) -> String {
    format!("az-pair-{}", hex(code_id))
}

/// A `.local` host name for this PC from its computer name: lowercase ASCII letters, digits and hyphens.
pub fn local_host_name(computer: &str) -> String {
    let mut label: String = computer.chars().map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '-' }).collect();
    label = label.trim_matches('-').chars().take(63).collect::<String>().trim_end_matches('-').to_owned();
    if label.is_empty() {
        label = "windows-pc".into();
    }
    format!("{label}.local")
}

// MARK: - Code, invite, record

pub struct Code {
    pub id: [u8; 16],
    secret: [u8; 32],
}

impl Code {
    pub fn generate() -> Self {
        Code { id: random_bytes::<16>(), secret: random_bytes::<32>() }
    }
    /// Fixed inputs, for vectors.
    pub fn from_parts(id: [u8; 16], secret: [u8; 32]) -> Self {
        Code { id, secret }
    }
    /// Bytes for the QR. Shown on this screen only, never logged or sent.
    pub fn qr_secret(&self) -> &[u8; 32] {
        &self.secret
    }
}

/// What the QR carries (`RegistrationInvite`, version 2: nearby services, no self-hosted relay).
pub struct Invite {
    pub mac_fingerprint: [u8; 32],
    pub code_id: [u8; 16],
    secret: [u8; 32],
    pub mac_name: String,
    pub host_name: String,
    pub nearby_registration_service: String,
    pub nearby_screen_service: String,
}

pub const INVITE_PREFIX: &str = "agentstoz-screen:";

impl Invite {
    pub fn new(mac_fingerprint: [u8; 32], code: &Code, mac_name: &str, host_name: &str) -> Result<Self, PairError> {
        let invite = Invite {
            mac_fingerprint,
            code_id: code.id,
            secret: code.secret,
            mac_name: mac_name.into(),
            host_name: host_name.into(),
            nearby_registration_service: registration_service(&code.id),
            nearby_screen_service: screen_service(&mac_fingerprint),
        };
        invite.check()?;
        Ok(invite)
    }

    fn check(&self) -> Result<(), PairError> {
        if !is_display_safe_name(&self.mac_name, MAX_TEXT_BYTES)
            || !is_local_host_name(&self.host_name)
            || !is_service_name(&self.nearby_registration_service)
            || !is_service_name(&self.nearby_screen_service)
        {
            return Err(PairError::Malformed);
        }
        Ok(())
    }

    fn fields(&self) -> Vec<Vec<u8>> {
        vec![
            2u16.to_be_bytes().to_vec(),
            self.mac_fingerprint.to_vec(),
            self.code_id.to_vec(),
            self.secret.to_vec(),
            self.mac_name.as_bytes().to_vec(),
            self.host_name.as_bytes().to_vec(),
            Vec::new(),
            0u16.to_be_bytes().to_vec(),
            0u16.to_be_bytes().to_vec(),
            self.nearby_registration_service.as_bytes().to_vec(),
            self.nearby_screen_service.as_bytes().to_vec(),
            Vec::new(),
            Vec::new(),
            Vec::new(),
        ]
    }

    /// `RegistrationInvite.text`: the prefix and base64url (no padding) of fourteen length-prefixed fields.
    pub fn text(&self) -> String {
        let encoded = length_prefixed::encode(&self.fields());
        format!("{INVITE_PREFIX}{}", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(encoded))
    }

    /// The phone's reading of a version-2 invitation without a relay (`RegistrationInvite.init(text:)`), for checks.
    pub fn parse(text: &str) -> Result<Self, PairError> {
        let body = text.strip_prefix(INVITE_PREFIX).ok_or(PairError::Malformed)?;
        if text.len() > 2048 || !body.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
            return Err(PairError::Malformed);
        }
        let data = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(body).map_err(|_| PairError::Malformed)?;
        let f = length_prefixed::decode(&data, 14).map_err(|_| PairError::Malformed)?;
        let text = |b: &Vec<u8>| String::from_utf8(b.clone()).map_err(|_| PairError::Malformed);
        if f[0] != 2u16.to_be_bytes() || !f[6].is_empty() || f[7] != [0, 0] || f[8] != [0, 0] || !f[11].is_empty() || !f[12].is_empty() || !f[13].is_empty() {
            return Err(PairError::Malformed);
        }
        let invite = Invite {
            mac_fingerprint: f[1].as_slice().try_into().map_err(|_| PairError::Malformed)?,
            code_id: f[2].as_slice().try_into().map_err(|_| PairError::Malformed)?,
            secret: f[3].as_slice().try_into().map_err(|_| PairError::Malformed)?,
            mac_name: text(&f[4])?,
            host_name: text(&f[5])?,
            nearby_registration_service: text(&f[9])?,
            nearby_screen_service: text(&f[10])?,
        };
        invite.check()?;
        Ok(invite)
    }

    pub fn code(&self) -> Code {
        Code { id: self.code_id, secret: self.secret }
    }
}

/// `RegistrationRecord`: what the phone registers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Record {
    pub mac_fingerprint: [u8; 32],
    pub code_id: [u8; 16],
    pub device_key: [u8; 65],
    pub device_name: String,
    pub device_model: String,
}

impl Record {
    pub fn encoded(&self) -> Vec<u8> {
        length_prefixed::encode(&[
            PROTOCOL_NAME.as_bytes(),
            &REGISTRATION_VERSION.to_be_bytes(),
            &self.mac_fingerprint,
            &self.code_id,
            &self.device_key,
            self.device_name.as_bytes(),
            self.device_model.as_bytes(),
        ])
    }

    pub fn decode(data: &[u8]) -> Result<Self, PairError> {
        let f = length_prefixed::decode(data, 7).map_err(|_| PairError::Malformed)?;
        if f[0] != PROTOCOL_NAME.as_bytes() || f[1] != REGISTRATION_VERSION.to_be_bytes() || f[4].len() != 65 || f[4][0] != 0x04 {
            return Err(PairError::Malformed);
        }
        crate::value::key(&crate::value::b64(&f[4])).map_err(|_| PairError::Malformed)?;
        let name = String::from_utf8(f[5].clone()).map_err(|_| PairError::Malformed)?;
        let model = String::from_utf8(f[6].clone()).map_err(|_| PairError::Malformed)?;
        if !is_display_safe_name(&name, MAX_TEXT_BYTES) || !is_display_safe_name(&model, MAX_TEXT_BYTES) {
            return Err(PairError::Malformed);
        }
        Ok(Record {
            mac_fingerprint: f[2].as_slice().try_into().map_err(|_| PairError::Malformed)?,
            code_id: f[3].as_slice().try_into().map_err(|_| PairError::Malformed)?,
            device_key: f[4].as_slice().try_into().map_err(|_| PairError::Malformed)?,
            device_name: name,
            device_model: model,
        })
    }

    /// The device ID: SHA-256 of its public key (`ScreenControlIdentity.fingerprint`).
    pub fn device_id(&self) -> [u8; 32] {
        sha256(&self.device_key)
    }

    /// The clientDataHash the phone gave App Attest.
    pub fn attestation_client_data_hash(&self) -> [u8; 32] {
        let domain = format!("{} registration attestation", label(REGISTRATION_VERSION));
        sha256(&length_prefixed::encode(&[domain.as_bytes(), &self.encoded()]))
    }

    fn digest(&self) -> [u8; 32] {
        sha256(&self.encoded())
    }
}

fn hmac(secret: &[u8; 32], message: &[u8]) -> [u8; 32] {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(secret).expect("any key length");
    mac.update(message);
    mac.finalize().into_bytes().into()
}

/// `RegistrationProof.proof`: what the phone sends to show it saw the QR.
pub fn proof(record: &Record, code: &Code) -> [u8; 32] {
    hmac(&code.secret, &record.digest())
}

/// `RegistrationProof.sas`: the six digits both screens show.
pub fn sas(record: &Record, code: &Code) -> String {
    let mac = hmac(&code.secret, &[b"sas".as_slice(), &record.digest()].concat());
    format!("{:06}", u32::from_be_bytes([mac[0], mac[1], mac[2], mac[3]]) % 1_000_000)
}

fn signed_label(suffix: &str) -> String {
    format!("{}{suffix}", label(REGISTRATION_VERSION))
}

pub fn acknowledgement_data(record: &Record) -> Vec<u8> {
    [signed_label(" registration acknowledgement").as_bytes(), &record.digest()].concat()
}

pub fn approval_data(record: &Record) -> Vec<u8> {
    [signed_label(" registration approved").as_bytes(), &record.digest()].concat()
}

/// `RegistrationAcknowledgement.make`: this PC's key and its signature, so the phone pins it to the QR fingerprint.
pub fn acknowledgement(record: &Record, signer: &dyn Signer) -> Result<Vec<u8>, PairError> {
    let signature = signer.sign(&acknowledgement_data(record))?;
    Ok(length_prefixed::encode(&[signer.public_key().as_slice(), &signature]))
}

/// `RegistrationApproval.make`: the person here approved exactly this record.
pub fn approval(record: &Record, signer: &dyn Signer) -> Result<[u8; 64], PairError> {
    Ok(signer.sign(&approval_data(record))?)
}

/// `RegistrationWire.reply`: 1 and the payload, or 0 alone for a refusal that never says why.
pub fn reply(payload: Option<&[u8]>) -> Vec<u8> {
    match payload {
        Some(p) => [&[1u8][..], p].concat(),
        None => vec![0],
    }
}

// MARK: - The window

/// What a valid attestation proved (`AppAttestation`); only the key ID is kept, as on the Mac.
pub trait Attester: Send + Sync {
    fn verify(&self, attestation: &[u8], key_id: &[u8], client_data_hash: &[u8; 32], now_secs: u64) -> Result<(), String>;
}

/// What this PC has after a valid request.
#[derive(Debug, Clone)]
pub struct Acceptance {
    pub record: Record,
    pub sas: String,
    pub attestation_key_id: Vec<u8>,
    pub acknowledgement: Vec<u8>,
}

/// One QR (`RegistrationWindow`): it accepts one device and closes on the first attempt that names its code.
pub struct Window {
    code: Code,
    mac_fingerprint: [u8; 32],
    opened: Instant,
    consumed: bool,
}

impl Window {
    pub fn new(code: Code, mac_fingerprint: [u8; 32], opened: Instant) -> Self {
        Window { code, mac_fingerprint, opened, consumed: false }
    }

    pub fn code(&self) -> &Code {
        &self.code
    }

    pub fn is_open(&self, now: Instant) -> bool {
        !self.consumed && now.saturating_duration_since(self.opened) <= CODE_LIFETIME
    }

    pub fn close(&mut self) {
        self.consumed = true;
    }

    /// `RegistrationWindow.verify`, in its order. A request that names another code leaves the window open.
    #[allow(clippy::too_many_arguments)]
    pub fn verify(&mut self, record: &[u8], proof: &[u8], attestation: &[u8], key_id: &[u8], attester: &dyn Attester, signer: &dyn Signer, now: Instant, now_secs: u64) -> Result<Acceptance, PairError> {
        if self.consumed {
            return Err(PairError::AlreadyUsed);
        }
        let record = Record::decode(record)?;
        if record.code_id != self.code.id {
            return Err(PairError::Mismatch);
        }
        self.consumed = true;
        if now.saturating_duration_since(self.opened) > CODE_LIFETIME {
            return Err(PairError::Expired);
        }
        if record.mac_fingerprint != self.mac_fingerprint {
            return Err(PairError::Mismatch);
        }
        let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(&self.code.secret).expect("any key length");
        mac.update(&record.digest());
        mac.verify_slice(proof).map_err(|_| PairError::InvalidProof)?;
        attester.verify(attestation, key_id, &record.attestation_client_data_hash(), now_secs).map_err(PairError::UntrustedApp)?;
        Ok(Acceptance {
            sas: sas(&record, &self.code),
            attestation_key_id: key_id.to_vec(),
            acknowledgement: acknowledgement(&record, signer)?,
            record,
        })
    }
}

// MARK: - Frames

/// One frame at a time in each direction (`ScreenFrameTransport`).
pub trait Frames {
    fn receive(&mut self) -> Result<Vec<u8>, PairError>;
    fn send(&mut self, payload: &[u8]) -> Result<(), PairError>;
}

/// `FrameReader`: a 4-byte big-endian length, then the payload (1…`max`).
pub struct Framed<S> {
    pub stream: S,
    max: usize,
}

impl<S: Read + Write> Framed<S> {
    pub fn new(stream: S, max: usize) -> Self {
        Framed { stream, max }
    }
}

fn io(e: std::io::Error) -> PairError {
    match e.kind() {
        std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock => PairError::TimedOut,
        _ => PairError::Closed,
    }
}

impl<S: Read + Write> Frames for Framed<S> {
    fn receive(&mut self) -> Result<Vec<u8>, PairError> {
        let mut header = [0u8; 4];
        self.stream.read_exact(&mut header).map_err(io)?;
        let length = u32::from_be_bytes(header) as usize;
        if length == 0 || length > self.max {
            return Err(PairError::BadFrame);
        }
        let mut payload = vec![0u8; length];
        self.stream.read_exact(&mut payload).map_err(io)?;
        Ok(payload)
    }

    fn send(&mut self, payload: &[u8]) -> Result<(), PairError> {
        if payload.is_empty() || payload.len() > u32::MAX as usize {
            return Err(PairError::BadFrame);
        }
        let mut frame = (payload.len() as u32).to_be_bytes().to_vec();
        frame.extend_from_slice(payload);
        self.stream.write_all(&frame).map_err(io)?;
        self.stream.flush().map_err(io)
    }
}

/// `RegistrationPrivacyTransport`: QR v2 metadata (device name, App Attest) encrypted end to end under the QR secret.
/// Each sender picks a fresh 256-bit salt per connection, so the same QR never reuses a GCM key and nonce.
pub struct Private<F> {
    base: F,
    secret: [u8; 32],
    code_id: [u8; 16],
    outgoing: &'static str,
    incoming: &'static str,
    salt: [u8; 32],
    sent: u64,
    received: u64,
    peer_salt: Option<[u8; 32]>,
    limit: usize,
}

pub const PRIVACY_INFO: &str = "agentstoz.screen-registration/privacy/v2/";
const OVERHEAD: usize = 32 + 8 + 16;
const OUTER_LIMIT: usize = 16 * 1024;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Device,
    Mac,
}

impl<F: Frames> Private<F> {
    pub fn new(base: F, code: &Code, role: Role) -> Self {
        Self::with_salt(base, code, role, random_bytes::<32>())
    }

    pub fn with_salt(base: F, code: &Code, role: Role, salt: [u8; 32]) -> Self {
        let (outgoing, incoming) = if role == Role::Device { ("device", "mac") } else { ("mac", "device") };
        Private { base, secret: code.secret, code_id: code.id, outgoing, incoming, salt, sent: 0, received: 0, peer_salt: None, limit: OUTER_LIMIT - OVERHEAD }
    }

    fn cipher(&self, salt: &[u8; 32], direction: &str) -> Aes256Gcm {
        let hk = Hkdf::<Sha256>::new(Some(&[salt.as_slice(), &self.code_id].concat()), &self.secret);
        let mut key = [0u8; 32];
        hk.expand(format!("{PRIVACY_INFO}{direction}").as_bytes(), &mut key).expect("32 bytes is a valid length");
        Aes256Gcm::new_from_slice(&key).expect("32-byte key")
    }

    pub fn set_limit(&mut self, value: usize) {
        self.limit = value.min(OUTER_LIMIT - OVERHEAD);
    }
}

impl<F: Frames> Frames for Private<F> {
    fn receive(&mut self) -> Result<Vec<u8>, PairError> {
        let frame = self.base.receive()?;
        if frame.len() <= OVERHEAD || frame.len() > OUTER_LIMIT {
            return Err(PairError::BadFrame);
        }
        let salt: [u8; 32] = frame[..32].try_into().expect("32 bytes");
        let counter = u64::from_be_bytes(frame[32..40].try_into().expect("8 bytes"));
        if counter != self.received || counter == u64::MAX || self.peer_salt.is_some_and(|s| s != salt) {
            return Err(PairError::BadFrame);
        }
        let mut nonce = [0u8; 12];
        nonce[4..].copy_from_slice(&frame[32..40]);
        let plain = self
            .cipher(&salt, self.incoming)
            .decrypt(Nonce::from_slice(&nonce), Payload { msg: &frame[40..], aad: &frame[..40] })
            .map_err(|_| PairError::BadFrame)?;
        if plain.len() > self.limit {
            return Err(PairError::BadFrame);
        }
        self.peer_salt = Some(salt);
        self.received += 1;
        Ok(plain)
    }

    fn send(&mut self, payload: &[u8]) -> Result<(), PairError> {
        if payload.is_empty() || payload.len() > self.limit || self.sent == u64::MAX {
            return Err(PairError::BadFrame);
        }
        let mut header = self.salt.to_vec();
        header.extend_from_slice(&self.sent.to_be_bytes());
        let mut nonce = [0u8; 12];
        nonce[4..].copy_from_slice(&self.sent.to_be_bytes());
        let sealed = self
            .cipher(&self.salt, self.outgoing)
            .encrypt(Nonce::from_slice(&nonce), Payload { msg: payload, aad: &header })
            .map_err(|_| PairError::BadFrame)?;
        self.sent += 1;
        header.extend_from_slice(&sealed);
        self.base.send(&header)
    }
}

// MARK: - The host side of one request

/// A verified request waiting for the person here (`PendingRegistration`). Exactly one of `approve` or `refuse`
/// reaches the phone; dropping it refuses.
pub struct Pending<F: Frames> {
    pub acceptance: Acceptance,
    frames: Option<F>,
}

impl<F: Frames> Pending<F> {
    /// Only after Windows Hello approved this device and the registry holds it.
    pub fn approve(mut self, signer: &dyn Signer) -> Result<(), PairError> {
        let approval = approval(&self.acceptance.record, signer)?;
        let mut frames = self.frames.take().ok_or(PairError::Closed)?;
        frames.send(&reply(Some(&approval)))
    }

    pub fn refuse(mut self) {
        if let Some(mut f) = self.frames.take() {
            let _ = f.send(&reply(None));
        }
    }
}

impl<F: Frames> Drop for Pending<F> {
    fn drop(&mut self) {
        if let Some(mut f) = self.frames.take() {
            let _ = f.send(&reply(None));
        }
    }
}

/// `RegistrationHost.accept` for one connection: read the request, check it against the window, send the
/// acknowledgement. `window` is locked only around the check; a refusal is generic once the window is used up.
pub fn accept<F: Frames>(
    mut frames: F,
    window: &std::sync::Mutex<Window>,
    attester: &dyn Attester,
    signer: &dyn Signer,
    now_secs: u64,
) -> Result<Pending<F>, PairError> {
    let outcome = (|| {
        let request = frames.receive()?;
        let f = length_prefixed::decode(&request, 4).map_err(|_| PairError::Malformed)?;
        let acceptance = window.lock().unwrap_or_else(|e| e.into_inner()).verify(&f[0], &f[1], &f[2], &f[3], attester, signer, Instant::now(), now_secs)?;
        frames.send(&reply(Some(&acceptance.acknowledgement)))?;
        Ok(acceptance)
    })();
    match outcome {
        Ok(acceptance) => Ok(Pending { acceptance, frames: Some(frames) }),
        Err(e) => {
            if !window.lock().unwrap_or_else(|e| e.into_inner()).is_open(Instant::now()) {
                let _ = frames.send(&reply(None));
            }
            Err(e)
        }
    }
}

/// The phone's side (`RegistrationClient.exchange`), for in-process checks of this PC's host side.
pub mod client {
    use super::*;
    use crate::access::verify;

    /// Sends the request and returns (the SAS, the approval) once this PC signed both.
    pub fn register<F: Frames>(frames: &mut F, record: &Record, code: &Code, attestation: &[u8], key_id: &[u8], mac_fingerprint: &[u8; 32]) -> Result<(String, [u8; 64]), PairError> {
        frames.send(&length_prefixed::encode(&[record.encoded().as_slice(), &proof(record, code), attestation, key_id]))?;
        let ack = open(&frames.receive()?)?;
        let f = length_prefixed::decode(&ack, 2).map_err(|_| PairError::Malformed)?;
        if f[0].len() != 65 || f[1].len() != 64 || sha256(&f[0]) != *mac_fingerprint {
            return Err(PairError::Mismatch);
        }
        let key = crate::value::key(&crate::value::b64(&f[0])).map_err(|_| PairError::Malformed)?;
        if !verify(&key, &acknowledgement_data(record), &f[1]) {
            return Err(PairError::Mismatch);
        }
        let shown = sas(record, code);
        let approval = open(&frames.receive()?)?;
        if !verify(&key, &approval_data(record), &approval) {
            return Err(PairError::Mismatch);
        }
        Ok((shown, approval.try_into().map_err(|_| PairError::Malformed)?))
    }

    fn open(reply: &[u8]) -> Result<Vec<u8>, PairError> {
        match reply.first() {
            Some(1) if reply.len() > 1 => Ok(reply[1..].to_vec()),
            Some(0) if reply.len() == 1 => Err(PairError::Refused),
            _ => Err(PairError::Malformed),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_follow_the_display_rule() {
        assert!(is_display_safe_name("최천성의 iPhone", 64));
        assert!(is_display_safe_name("iPad14,1", 64));
        assert!(!is_display_safe_name("", 64));
        assert!(!is_display_safe_name("a\u{202E}b", 64), "a bidirectional override");
        assert!(!is_display_safe_name("a\nb", 64));
        assert!(!is_display_safe_name("a\u{2028}b", 64), "a line separator");
        assert!(!is_display_safe_name("e\u{0301}", 64), "not NFC");
        assert!(!is_display_safe_name(&"가".repeat(33), 200), "33 visible characters");
        assert!(!is_display_safe_name(&"가".repeat(22), 64), "66 UTF-8 bytes");
        assert!(!is_display_safe_name("\u{E000}", 64), "private use");
    }

    #[test]
    fn host_and_service_names() {
        assert_eq!(local_host_name("DESKTOP-AB12_C"), "desktop-ab12-c.local");
        assert!(is_local_host_name(&local_host_name("DESKTOP-AB12_C")));
        assert_eq!(local_host_name("__"), "windows-pc.local");
        assert_eq!(registration_service(&[0xab; 16]), format!("az-pair-{}", "ab".repeat(16)));
        assert_eq!(screen_service(&[0x01; 32]), format!("az-screen-{}", "01".repeat(12)));
        assert!(is_service_name(&registration_service(&[0xab; 16])));
    }
}
