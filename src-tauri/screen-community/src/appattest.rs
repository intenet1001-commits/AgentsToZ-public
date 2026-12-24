//! The phone's App Attest attestation, checked offline exactly as the Mac's `AppAttestVerifier` (AppAttest.swift):
//! the chain to the pinned Apple App Attestation root and nothing else, the nonce in the leaf, the key identifier,
//! the app identifier, the counter, the environment and the credential ID. Only a genuine AgentsToZ build on a
//! genuine Apple device can register, so a script that photographed the QR cannot.

use std::collections::BTreeMap;
use std::time::Duration;

use rustls_pki_types::{CertificateDer, UnixTime};

use crate::phone::Attester;
use crate::sha256;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AttestError {
    Malformed,
    UntrustedChain,
    NonceMismatch,
    KeyMismatch,
    WrongApp,
    CounterNotZero,
    WrongEnvironment,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Environment {
    Development,
    Production,
}

impl Environment {
    fn aaguid(self) -> [u8; 16] {
        match self {
            Environment::Development => *b"appattestdevelop",
            Environment::Production => *b"appattest\0\0\0\0\0\0\0",
        }
    }
}

/// Apple App Attestation Root CA, valid 2020-03-18 to 2045-03-15 (the Mac's `appAttestationRoot`, same base64).
pub const ROOT: &str = concat!(
    "MIICITCCAaegAwIBAgIQC/O+DvHN0uD7jG5yH2IXmDAKBggqhkjOPQQDAzBSMSYwJAYDVQQDDB1BcHBsZSBBcHAgQXR0ZXN0",
    "YXRpb24gUm9vdCBDQTETMBEGA1UECgwKQXBwbGUgSW5jLjETMBEGA1UECAwKQ2FsaWZvcm5pYTAeFw0yMDAzMTgxODMyNTNa",
    "Fw00NTAzMTUwMDAwMDBaMFIxJjAkBgNVBAMMHUFwcGxlIEFwcCBBdHRlc3RhdGlvbiBSb290IENBMRMwEQYDVQQKDApBcHBs",
    "ZSBJbmMuMRMwEQYDVQQIDApDYWxpZm9ybmlhMHYwEAYHKoZIzj0CAQYFK4EEACIDYgAERTHhmLW07ATaFQIEVwTtT4dyctdh",
    "NbJhFs/Ii2FdCgAHGbpphY3+d8qjuDngIN3WVhQUBHAoMeQ/cLiP1sOUtgjqK9auYen1mMEvRq9Sk3Jm5X8U62H+xTD3FE9T",
    "gS41o0IwQDAPBgNVHRMBAf8EBTADAQH/MB0GA1UdDgQWBBSskRBTM72+aEH/pwyp5frq5eWKoTAOBgNVHQ8BAf8EBAMCAQYw",
    "CgYIKoZIzj0EAwMDaAAwZQIwQgFGnByvsiVbpTKwSga0kP0e8EeDS4+sQmTvb7vn53O5+FRXgeLhpJ06ysC5PrOyAjEAp5U4",
    "xDgEgllF7En3VcE3iexZZtKeYnpqtijVoyFraWVIyd/dganmrduC1bmTBGwD",
);

/// 1.2.840.113635.100.8.2, the leaf extension that carries the nonce.
const NONCE_OID: [u8; 9] = [0x2A, 0x86, 0x48, 0x86, 0xF7, 0x63, 0x64, 0x08, 0x02];

pub struct Verifier {
    app_id: String,
    environment: Environment,
    root: Vec<u8>,
}

impl Verifier {
    pub fn new(team_id: &str, bundle_id: &str, environment: Environment) -> Self {
        use base64::Engine;
        let root = base64::engine::general_purpose::STANDARD.decode(ROOT).expect("the pinned root is valid base64");
        Verifier { app_id: format!("{team_id}.{bundle_id}"), environment, root }
    }

    /// What the Mac accepts (`ScreenService.attestationVerifiers`): the TestFlight and App Store bundles, each in
    /// production and development.
    pub fn agentstoz() -> AnyOf {
        AnyOf(
            ["com.intenet.agentstoz.mobile.testflight", "com.intenet.agentstoz.mobile"]
                .iter()
                .flat_map(|b| [Environment::Production, Environment::Development].map(|e| Verifier::new("DA8QKAQ2C9", b, e)))
                .collect(),
        )
    }

    /// Returns the certified key (X9.63) on success.
    pub fn check(&self, attestation: &[u8], key_id: &[u8], client_data_hash: &[u8; 32], now_secs: u64) -> Result<[u8; 65], AttestError> {
        use AttestError::*;
        if key_id.len() != 32 {
            return Err(Malformed);
        }
        let object = match cbor::decode(attestation)? {
            cbor::Value::Map(m) => m,
            _ => return Err(Malformed),
        };
        if object.get("fmt") != Some(&cbor::Value::Text("apple-appattest".into())) {
            return Err(Malformed);
        }
        let (Some(cbor::Value::Map(statement)), Some(cbor::Value::Bytes(auth_data))) = (object.get("attStmt"), object.get("authData")) else {
            return Err(Malformed);
        };
        let (Some(cbor::Value::Array(chain)), Some(cbor::Value::Bytes(_receipt))) = (statement.get("x5c"), statement.get("receipt")) else {
            return Err(Malformed);
        };
        let [cbor::Value::Bytes(leaf), cbor::Value::Bytes(intermediate)] = chain.as_slice() else { return Err(Malformed) };

        // 1. The leaf and intermediate chain to the pinned root, and to nothing else, at `now`.
        let root = CertificateDer::from(self.root.as_slice());
        let anchor = webpki::anchor_from_trusted_cert(&root).map_err(|_| Malformed)?;
        let leaf_der = CertificateDer::from(leaf.as_slice());
        let end = webpki::EndEntityCert::try_from(&leaf_der).map_err(|_| Malformed)?;
        let intermediates = [CertificateDer::from(intermediate.as_slice())];
        end.verify_for_usage(
            webpki::ALL_VERIFICATION_ALGS,
            &[anchor],
            &intermediates,
            UnixTime::since_unix_epoch(Duration::from_secs(now_secs)),
            webpki::KeyUsage::client_auth(),
            None,
            None,
        )
        .map_err(|_| UntrustedChain)?;

        // 2–3. The leaf vouches for exactly this authData and this request.
        let (nonce, key) = der::leaf(leaf)?;
        if nonce != sha256(&[auth_data.as_slice(), client_data_hash].concat()) {
            return Err(NonceMismatch);
        }
        // 4. The certified key is the key the phone named.
        if sha256(&key) != key_id[..] {
            return Err(KeyMismatch);
        }
        // 5–8. authData: rpIdHash(32) flags(1) counter(4) aaguid(16) credentialIdLength(2) credentialId …
        let b = auth_data.as_slice();
        if b.len() < 55 {
            return Err(Malformed);
        }
        let length = (b[53] as usize) << 8 | b[54] as usize;
        if b.len() < 55 + length {
            return Err(Malformed);
        }
        if b[..32] != sha256(self.app_id.as_bytes()) {
            return Err(WrongApp);
        }
        if b[33..37].iter().any(|x| *x != 0) {
            return Err(CounterNotZero);
        }
        if b[37..53] != self.environment.aaguid() {
            return Err(WrongEnvironment);
        }
        if b[55..55 + length] != *key_id {
            return Err(KeyMismatch);
        }
        Ok(key)
    }
}

/// `AnyAppAttestVerifier`: accepted when one verifier accepts; reports the most telling refusal.
pub struct AnyOf(pub Vec<Verifier>);

impl AnyOf {
    pub fn check(&self, attestation: &[u8], key_id: &[u8], client_data_hash: &[u8; 32], now_secs: u64) -> Result<[u8; 65], AttestError> {
        let mut refusal = AttestError::WrongApp;
        for v in &self.0 {
            match v.check(attestation, key_id, client_data_hash, now_secs) {
                Ok(key) => return Ok(key),
                Err(e) => {
                    if (e != AttestError::WrongApp && e != AttestError::WrongEnvironment) || refusal == AttestError::WrongApp {
                        refusal = e;
                    }
                }
            }
        }
        Err(refusal)
    }
}

impl Attester for AnyOf {
    fn verify(&self, attestation: &[u8], key_id: &[u8], client_data_hash: &[u8; 32], now_secs: u64) -> Result<(), String> {
        self.check(attestation, key_id, client_data_hash, now_secs).map(|_| ()).map_err(|e| format!("{e:?}"))
    }
}

/// Just enough definite-length CBOR for an attestation object (the Mac's `CBOR`).
mod cbor {
    use super::*;

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub enum Value {
        Unsigned(u64),
        Negative(u64),
        Bytes(Vec<u8>),
        Text(String),
        Array(Vec<Value>),
        Map(BTreeMap<String, Value>),
    }

    const MAX_DEPTH: usize = 8;
    const MAX_ITEMS: u64 = 64;

    pub fn decode(data: &[u8]) -> Result<Value, AttestError> {
        let mut r = Reader { b: data, i: 0 };
        let v = r.item(0)?;
        if r.i != data.len() {
            return Err(AttestError::Malformed);
        }
        Ok(v)
    }

    struct Reader<'a> {
        b: &'a [u8],
        i: usize,
    }

    impl Reader<'_> {
        fn take(&mut self, n: u64) -> Result<&[u8], AttestError> {
            if n > (self.b.len() - self.i) as u64 {
                return Err(AttestError::Malformed);
            }
            let s = &self.b[self.i..self.i + n as usize];
            self.i += n as usize;
            Ok(s)
        }
        fn argument(&mut self, info: u8) -> Result<u64, AttestError> {
            match info {
                0..=23 => Ok(info as u64),
                24..=27 => Ok(self.take(1 << (info - 24))?.iter().fold(0u64, |a, b| a << 8 | *b as u64)),
                _ => Err(AttestError::Malformed),
            }
        }
        fn item(&mut self, depth: usize) -> Result<Value, AttestError> {
            if depth > MAX_DEPTH {
                return Err(AttestError::Malformed);
            }
            let initial = self.take(1)?[0];
            let arg = self.argument(initial & 0x1F)?;
            match initial >> 5 {
                0 => Ok(Value::Unsigned(arg)),
                1 => Ok(Value::Negative(arg)),
                2 => Ok(Value::Bytes(self.take(arg)?.to_vec())),
                3 => String::from_utf8(self.take(arg)?.to_vec()).map(Value::Text).map_err(|_| AttestError::Malformed),
                4 => {
                    if arg > MAX_ITEMS {
                        return Err(AttestError::Malformed);
                    }
                    (0..arg).map(|_| self.item(depth + 1)).collect::<Result<Vec<_>, _>>().map(Value::Array)
                }
                5 => {
                    if arg > MAX_ITEMS {
                        return Err(AttestError::Malformed);
                    }
                    let mut map = BTreeMap::new();
                    for _ in 0..arg {
                        let Value::Text(key) = self.item(depth + 1)? else { return Err(AttestError::Malformed) };
                        if map.contains_key(&key) {
                            return Err(AttestError::Malformed);
                        }
                        let value = self.item(depth + 1)?;
                        map.insert(key, value);
                    }
                    Ok(Value::Map(map))
                }
                _ => Err(AttestError::Malformed),
            }
        }
    }
}

/// Just enough DER to walk a certificate (the Mac's `DER`): single-byte tags, minimal definite lengths.
mod der {
    use super::*;

    pub struct Node<'a> {
        pub tag: u8,
        pub content: &'a [u8],
    }

    pub fn nodes(b: &[u8]) -> Result<Vec<Node<'_>>, AttestError> {
        let mut out = Vec::new();
        let mut i = 0;
        while i < b.len() {
            if b.len() - i < 2 || b[i] & 0x1F == 0x1F {
                return Err(AttestError::Malformed);
            }
            let tag = b[i];
            let mut length = b[i + 1] as usize;
            i += 2;
            if length & 0x80 != 0 {
                let count = length & 0x7F;
                if !(1..=3).contains(&count) || b.len() - i < count || b[i] == 0 {
                    return Err(AttestError::Malformed);
                }
                length = b[i..i + count].iter().fold(0usize, |a, x| a << 8 | *x as usize);
                if length < 0x80 {
                    return Err(AttestError::Malformed);
                }
                i += count;
            }
            if b.len() - i < length {
                return Err(AttestError::Malformed);
            }
            out.push(Node { tag, content: &b[i..i + length] });
            i += length;
        }
        Ok(out)
    }

    pub fn only(b: &[u8]) -> Result<Option<Node<'_>>, AttestError> {
        let mut all = nodes(b)?;
        Ok(if all.len() == 1 { all.pop() } else { None })
    }

    /// The leaf's nonce (`AppAttestVerifier.nonce(inLeaf:)`, the extension exactly once) and its P-256 key.
    pub fn leaf(certificate: &[u8]) -> Result<([u8; 32], [u8; 65]), AttestError> {
        use AttestError::Malformed;
        let cert = only(certificate)?.filter(|n| n.tag == 0x30).ok_or(Malformed)?;
        let tbs = nodes(cert.content)?.into_iter().next().filter(|n| n.tag == 0x30).ok_or(Malformed)?;
        let parts = nodes(tbs.content)?;
        let wrappers: Vec<&Node> = parts.iter().filter(|n| n.tag == 0xA3).collect();
        if wrappers.len() != 1 {
            return Err(Malformed);
        }
        let extensions = only(wrappers[0].content)?.filter(|n| n.tag == 0x30).ok_or(Malformed)?;
        let mut found = None;
        for item in nodes(extensions.content)? {
            let parts = nodes(item.content)?;
            let shaped = item.tag == 0x30 && (parts.len() == 2 || (parts.len() == 3 && parts[1].tag == 0x01)) && parts[0].tag == 0x06;
            let value = parts.last().filter(|v| shaped && v.tag == 0x04).ok_or(Malformed)?;
            if parts[0].content != NONCE_OID {
                continue;
            }
            if found.is_some() {
                return Err(Malformed);
            }
            let sequence = only(value.content)?.filter(|n| n.tag == 0x30).ok_or(Malformed)?;
            let tagged = only(sequence.content)?.filter(|n| n.tag == 0xA1).ok_or(Malformed)?;
            let octets = only(tagged.content)?.filter(|n| n.tag == 0x04 && n.content.len() == 32).ok_or(Malformed)?;
            found = Some(<[u8; 32]>::try_from(octets.content).expect("32 bytes"));
        }
        let nonce = found.ok_or(Malformed)?;
        // tbsCertificate: [0] version, serial, signature, issuer, validity, subject, subjectPublicKeyInfo, …
        let spki = parts.iter().filter(|n| n.tag == 0x30).nth(4).ok_or(Malformed)?;
        let spki_parts = nodes(spki.content)?;
        let bits = spki_parts.get(1).filter(|n| n.tag == 0x03 && n.content.len() == 66 && n.content[0] == 0 && n.content[1] == 0x04).ok_or(Malformed)?;
        Ok((nonce, bits.content[1..].try_into().expect("65 bytes")))
    }
}
