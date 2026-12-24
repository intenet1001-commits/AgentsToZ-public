//! The phones registered at this PC by QR (`RegisteredDevice`, `RegistrationLifetime`, the Mac's `ScreenStore.devices`).
//!
//! Only public values are kept: each phone's P-256 public key, its name and model, the App Attest key ID and dates.
//! The Mac keeps this list in its keychain; here the file is sealed with this PC's TPM host key (the private key never
//! leaves the TPM), so a list that another program changed reads as unreadable and nothing in it is trusted.
//! A registration lasts 90 days from its approval or its last use, whichever is later (SR-13).

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use crate::access::{verify, AccessError, Signer};
use crate::value::{b64, key, unb64};

/// `RegistrationLifetime.unused`: 90 days without use.
pub const LIFETIME_MS: u64 = 90 * 24 * 60 * 60 * 1000;
/// `PushWire.maxDevices`: the most devices one push message names.
pub const MAX_NAMED: usize = 16;
const SEAL_DOMAIN: &[u8] = b"agentstoz.screen-control/windows registered phones v1\0";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Phone {
    pub public_key: [u8; 65],
    pub name: String,
    pub model: String,
    pub attestation_key_id: Vec<u8>,
    pub registered_at: u64,
    pub last_connected_at: Option<u64>,
}

impl Phone {
    /// SHA-256 of the public key, the device ID every message names.
    pub fn id(&self) -> [u8; 32] {
        crate::sha256(&self.public_key)
    }
    pub fn id_hex(&self) -> String {
        self.id().iter().map(|b| format!("{b:02x}")).collect()
    }
    pub fn last_use(&self) -> u64 {
        self.registered_at.max(self.last_connected_at.unwrap_or(self.registered_at))
    }
    pub fn expires_at(&self) -> u64 {
        self.last_use().saturating_add(LIFETIME_MS)
    }
    pub fn is_expired(&self, now_ms: u64) -> bool {
        now_ms >= self.expires_at()
    }

    fn to_value(&self) -> Value {
        json!({
            "publicKey": b64(&self.public_key), "name": self.name, "model": self.model,
            "attestationKeyID": b64(&self.attestation_key_id), "registeredAt": self.registered_at,
            "lastConnectedAt": self.last_connected_at,
        })
    }

    fn from_value(v: &Value) -> Option<Self> {
        let public = unb64(v["publicKey"].as_str()?, 87).ok()?;
        key(v["publicKey"].as_str()?).ok()?;
        Some(Phone {
            public_key: public.try_into().ok()?,
            name: v["name"].as_str()?.to_owned(),
            model: v["model"].as_str()?.to_owned(),
            attestation_key_id: unb64(v["attestationKeyID"].as_str()?, 128).ok()?,
            registered_at: v["registeredAt"].as_u64()?,
            last_connected_at: match &v["lastConnectedAt"] {
                Value::Null => None,
                n => Some(n.as_u64()?),
            },
        })
    }
}

/// The registrations still in use, the most recently used first, at most 16 (`ScreenPush.inUse`).
pub fn in_use(phones: &[Phone], now_ms: u64) -> Vec<[u8; 32]> {
    let mut live: Vec<&Phone> = phones.iter().filter(|p| !p.is_expired(now_ms)).collect();
    live.sort_by(|a, b| b.last_use().cmp(&a.last_use()));
    live.iter().map(|p| p.id()).take(MAX_NAMED).collect()
}

/// One row per key: approving the same key again renews it (SR-13) instead of adding a second row.
pub fn renewing(mut phones: Vec<Phone>, phone: Phone) -> Vec<Phone> {
    phones.retain(|p| p.public_key != phone.public_key);
    phones.push(phone);
    phones
}

/// The list, sealed: `{"version":1,"body":"<json>","signature":"<b64url>"}` over a domain and the body's bytes.
pub fn seal(phones: &[Phone], signer: &dyn Signer) -> Result<Vec<u8>, AccessError> {
    let body = serde_json::to_string(&json!({ "version": 1, "phones": phones.iter().map(Phone::to_value).collect::<Vec<_>>() })).expect("JSON serializes");
    let signature = signer.sign(&[SEAL_DOMAIN, body.as_bytes()].concat())?;
    Ok(serde_json::to_vec_pretty(&json!({ "version": 1, "body": body, "signature": b64(&signature) })).expect("JSON serializes"))
}

/// Reads a sealed list. Anything not sealed by `host_key` is refused whole.
pub fn open(bytes: &[u8], host_key: &[u8; 65]) -> Result<Vec<Phone>, AccessError> {
    let unreadable = || AccessError::Service("PHONES_UNREADABLE".into());
    let outer: Value = serde_json::from_slice(bytes).map_err(|_| unreadable())?;
    let (Some(body), Some(signature)) = (outer["body"].as_str(), outer["signature"].as_str()) else { return Err(unreadable()) };
    let verifying = key(&b64(host_key)).map_err(|_| unreadable())?;
    let signature = unb64(signature, 128).map_err(|_| unreadable())?;
    if outer["version"] != 1 || !verify(&verifying, &[SEAL_DOMAIN, body.as_bytes()].concat(), &signature) {
        return Err(unreadable());
    }
    let inner: Value = serde_json::from_str(body).map_err(|_| unreadable())?;
    if inner["version"] != 1 {
        return Err(unreadable());
    }
    inner["phones"].as_array().ok_or_else(unreadable)?.iter().map(|p| Phone::from_value(p).ok_or_else(unreadable)).collect()
}

/// The registry this PC's window and its receiver share. Every change is saved before it counts.
pub struct Registry {
    path: Option<PathBuf>,
    signer: Arc<dyn Signer + Send + Sync>,
    phones: Mutex<Vec<Phone>>,
}

impl Registry {
    /// `path: None` keeps it in memory (tests). An unreadable file is an error, never an empty list that the next save
    /// would write over: the person must see that their registrations could not be read.
    pub fn open(path: Option<PathBuf>, signer: Arc<dyn Signer + Send + Sync>) -> Result<Self, AccessError> {
        let phones = match &path {
            Some(p) if p.exists() => open(&std::fs::read(p).map_err(|_| AccessError::Service("PHONES_UNREADABLE".into()))?, &signer.public_key())?,
            _ => Vec::new(),
        };
        Ok(Registry { path, signer, phones: Mutex::new(phones) })
    }

    pub fn list(&self) -> Vec<Phone> {
        self.phones.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn save(&self, next: Vec<Phone>) -> Result<(), AccessError> {
        let mut current = self.phones.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(path) = &self.path {
            let bytes = seal(&next, &*self.signer)?;
            if let Some(dir) = path.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            let temp = path.with_extension("tmp");
            std::fs::write(&temp, &bytes).and_then(|_| std::fs::rename(&temp, path)).map_err(|_| AccessError::Service("PHONES_NOT_SAVED".into()))?;
        }
        *current = next;
        Ok(())
    }

    pub fn add(&self, phone: Phone) -> Result<(), AccessError> {
        self.save(renewing(self.list(), phone))
    }

    /// Removes one registration; false when there was none.
    pub fn remove(&self, id: &[u8; 32]) -> Result<bool, AccessError> {
        let list = self.list();
        if !list.iter().any(|p| p.id() == *id) {
            return Ok(false);
        }
        self.save(list.into_iter().filter(|p| p.id() != *id).collect())?;
        Ok(true)
    }

    /// A registered key, while its registration lives (`RegisteredDeviceKeys.key(for:)`).
    pub fn key(&self, id: &[u8; 32], now_ms: u64) -> Option<[u8; 65]> {
        self.list().into_iter().find(|p| p.id() == *id && !p.is_expired(now_ms)).map(|p| p.public_key)
    }

    /// Some phone's registration is still in use (`ScreenPeerKeys.phoneInUse`).
    pub fn phone_in_use(&self, now_ms: u64) -> bool {
        self.list().iter().any(|p| !p.is_expired(now_ms))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn phone(byte: u8, registered_at: u64) -> Phone {
        let secret = p256::SecretKey::from_slice(&[byte; 32]).unwrap();
        let public: [u8; 65] = secret.public_key().to_sec1_bytes().as_ref().try_into().unwrap();
        Phone { public_key: public, name: format!("폰 {byte}"), model: "iPhone16,2".into(), attestation_key_id: vec![byte; 32], registered_at, last_connected_at: None }
    }

    #[test]
    fn ninety_days_from_approval_or_last_use() {
        let mut p = phone(1, 1_000);
        assert!(!p.is_expired(1_000 + LIFETIME_MS - 1));
        assert!(p.is_expired(1_000 + LIFETIME_MS), "the 90th day ends it, as `now >= expiry`");
        p.last_connected_at = Some(5_000);
        assert!(!p.is_expired(1_000 + LIFETIME_MS));
        assert!(p.is_expired(5_000 + LIFETIME_MS));
    }

    #[test]
    fn in_use_is_most_recent_first_and_skips_the_expired() {
        let list = vec![phone(1, 10), phone(2, 30), phone(3, 20)];
        assert_eq!(in_use(&list, 40), vec![list[1].id(), list[2].id(), list[0].id()]);
        assert_eq!(in_use(&list, 25 + LIFETIME_MS), vec![list[1].id()], "the two older ones ran out");
        let many: Vec<Phone> = (1..=20).map(|b| phone(b, b as u64)).collect();
        assert_eq!(in_use(&many, 100).len(), MAX_NAMED);
    }

    #[test]
    fn approving_the_same_key_again_renews_one_row() {
        let list = renewing(vec![phone(1, 10), phone(2, 20)], phone(1, 99));
        assert_eq!(list.len(), 2);
        assert_eq!(list.iter().find(|p| p.public_key == phone(1, 0).public_key).unwrap().registered_at, 99);
    }
}
