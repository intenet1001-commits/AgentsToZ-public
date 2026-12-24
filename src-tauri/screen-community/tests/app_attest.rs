//! App Attest against the real sample the Mac checks itself with (AppAttestVectors.swift, read from that file so the
//! two stay one source): it verifies at its capture time for its own app, and nowhere else.

use agentstoz_screen_community::appattest::{AttestError, Environment, Verifier};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;

struct Sample {
    team: String,
    bundle: String,
    key_id: Vec<u8>,
    client_data_hash: [u8; 32],
    public_key: Vec<u8>,
    captured_at: u64,
    attestation: Vec<u8>,
}

fn quoted(line: &str) -> Option<&str> {
    let start = line.find('"')? + 1;
    let end = start + line[start..].find('"')?;
    Some(&line[start..end])
}

fn sample() -> Sample {
    let text = include_str!("../../../native/screen-control/Tests/ScreenControlCoreTests/AppAttestVectors.swift");
    let lines: Vec<&str> = text.lines().collect();
    let after = |marker: &str| -> &str {
        let i = lines.iter().position(|l| l.contains(marker)).unwrap_or_else(|| panic!("{marker}"));
        quoted(lines[i]).or_else(|| quoted(lines[i + 1])).unwrap()
    };
    let block = |marker: &str| -> String {
        let i = lines.iter().position(|l| l.contains(marker)).unwrap();
        lines[i + 1..].iter().take_while(|l| !l.contains("].joined()")).filter_map(|l| quoted(l)).collect()
    };
    let decode = |s: &str| STANDARD.decode(s).unwrap();
    let spki = decode(after("static let publicKeyX963"));
    let captured = lines.iter().find(|l| l.contains("timeIntervalSince1970")).unwrap();
    let digits: String = captured.split("timeIntervalSince1970:").nth(1).unwrap().chars().filter(|c| c.is_ascii_digit()).collect();
    Sample {
        team: after("static let teamID").into(),
        bundle: after("static let bundleID").into(),
        key_id: decode(after("static let keyID")),
        client_data_hash: decode(after("static let clientDataHash")).try_into().unwrap(),
        public_key: spki[spki.len() - 65..].to_vec(),
        captured_at: digits.parse().unwrap(),
        attestation: decode(&block("static let attestation")),
    }
}

#[test]
fn the_real_sample_verifies_at_its_capture_time() {
    let s = sample();
    assert_eq!(s.captured_at, 1_605_996_780);
    let key = Verifier::new(&s.team, &s.bundle, Environment::Development).check(&s.attestation, &s.key_id, &s.client_data_hash, s.captured_at).unwrap();
    assert_eq!(key.to_vec(), s.public_key, "the certified key is the phone's registration key");
}

#[test]
fn anything_else_about_the_sample_is_refused() {
    let s = sample();
    let dev = Verifier::new(&s.team, &s.bundle, Environment::Development);
    let at = s.captured_at;
    assert!(Verifier::new(&s.team, "com.intenet.agentstoz.mobile", Environment::Development).check(&s.attestation, &s.key_id, &s.client_data_hash, at).is_err(), "another app");
    assert!(Verifier::new("DA8QKAQ2C9", &s.bundle, Environment::Development).check(&s.attestation, &s.key_id, &s.client_data_hash, at).is_err(), "another team");
    assert_eq!(Verifier::new(&s.team, &s.bundle, Environment::Production).check(&s.attestation, &s.key_id, &s.client_data_hash, at), Err(AttestError::WrongEnvironment));
    let mut hash = s.client_data_hash;
    hash[0] ^= 1;
    assert_eq!(dev.check(&s.attestation, &s.key_id, &hash, at), Err(AttestError::NonceMismatch), "bound to this registration");
    let mut key_id = s.key_id.clone();
    key_id[0] ^= 1;
    assert!(dev.check(&s.attestation, &key_id, &s.client_data_hash, at).is_err(), "the key ID is the key's hash");
    assert_eq!(dev.check(&s.attestation, &s.key_id, &s.client_data_hash, at + 3 * 86_400), Err(AttestError::UntrustedChain), "the leaf expired");
    assert!(dev.check(&s.attestation[..s.attestation.len() - 1], &s.key_id, &s.client_data_hash, at).is_err());
    assert!(Verifier::agentstoz().check(&s.attestation, &s.key_id, &s.client_data_hash, at).is_err(), "AgentsToZ only takes its own apps");
}
