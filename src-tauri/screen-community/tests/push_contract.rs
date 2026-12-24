//! Byte compatibility with the Mac's push messages (PushCommands.swift, PushRelay.swift) and the relay
//! (supabase/functions/screen-push/protocol.ts): the shared vectors in native/screen-control/Tests/PushContract.
//! Swift signs with random nonces, so its signatures are verified here and the messages are rebuilt byte for byte.

use agentstoz_screen_community::access::verify;
use agentstoz_screen_community::length_prefixed;
use agentstoz_screen_community::push::*;
use agentstoz_screen_community::sha256;
use agentstoz_screen_community::value::{b64, key};
use serde_json::Value;

fn vectors() -> Value {
    serde_json::from_str(include_str!("../../../native/screen-control/Tests/PushContract/vectors.json")).unwrap()
}

fn hex(s: &str) -> Vec<u8> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}

fn hex_of(v: &Value, k: &str) -> Vec<u8> {
    hex(v[k].as_str().unwrap())
}

fn verifies(public: &[u8], message: &[u8], signature: &[u8]) -> bool {
    verify(&key(&b64(public)).unwrap(), message, signature)
}

fn id32(b: &[u8]) -> [u8; 32] {
    b.try_into().unwrap()
}

fn outcome(byte: u8) -> Outcome {
    match byte {
        1 => Outcome::Applied,
        2 => Outcome::NothingToDo,
        3 => Outcome::Superseded,
        4 => Outcome::Refused,
        other => panic!("outcome {other}"),
    }
}

#[test]
fn the_mac_notify_message_is_rebuilt_byte_for_byte() {
    let v = vectors();
    let mac: [u8; 65] = hex_of(&v, "macPublic").try_into().unwrap();
    let message = hex_of(&v["notify"], "message");
    assert!(verifies(&mac, &message, &hex_of(&v["notify"], "signature")), "signed by the Mac's host key");
    let f = length_prefixed::decode(&message, 10).unwrap();
    assert_eq!(f[0], b"agentstoz.screen-control/v1 push notify");
    let kind = match f[2][0] {
        1 => EventKind::Connected,
        2 => EventKind::Registered,
        3 => EventKind::ControllerConnected,
        _ => EventKind::ControllerRegistered,
    };
    let recipients: Vec<[u8; 32]> = f[7].chunks(32).map(id32).collect();
    let rebuilt = event(
        &mac,
        kind,
        v["eventAt"].as_u64().unwrap(),
        v["macName"].as_str().unwrap(),
        &id32(&f[5]),
        v["actorName"].as_str().unwrap(),
        &recipients,
        v["issuedAt"].as_u64().unwrap(),
        Some(hex_of(&v, "nonce").try_into().unwrap()),
    )
    .unwrap();
    assert_eq!(rebuilt, message);
    assert_eq!(f[5], sha256(&hex_of(&v, "devicePublic")), "the actor is the device");
    assert_eq!(recipients, vec![sha256(&hex_of(&v, "otherPublic"))], "the other registered device is told, never the actor");
}

#[test]
fn the_phone_command_decodes_and_verifies_once() {
    let v = vectors();
    let mac = hex_of(&v, "macPublic");
    let device: [u8; 65] = hex_of(&v, "devicePublic").try_into().unwrap();
    let signed = Signed { message: hex_of(&v["command"], "message"), signature: hex_of(&v["command"], "signature") };
    assert_eq!(sha256(&signed.message).to_vec(), hex_of(&v["command"], "id"), "the command ID is the message hash");
    let command = Command::decode(&signed.message).unwrap();
    assert_eq!(command.encoded(), signed.message, "decode ∘ encode is the identity");
    assert_eq!(command.mac_fingerprint, sha256(&mac));
    assert_eq!(command.device_key, device);
    let verifier = Verifier::new(sha256(&mac));
    let lookup = |id: &[u8; 32]| (*id == sha256(&device)).then_some(device);
    let at = command.issued_at;
    assert_eq!(verifier.verify(&signed, &lookup, at).unwrap(), command);
    assert_eq!(verifier.verify(&signed, &lookup, at), Err(CommandError::Replayed), "each command once");
    let other = Verifier::new(sha256(&mac));
    assert_eq!(other.verify(&signed, &|_| None, at), Err(CommandError::UnknownDevice), "only this PC's registry commands it");
    assert_eq!(Verifier::new([0; 32]).verify(&signed, &lookup, at), Err(CommandError::OtherMac));
    let mut tampered = Signed { message: signed.message.clone(), signature: signed.signature.clone() };
    tampered.signature[10] ^= 1;
    assert_eq!(Verifier::new(sha256(&mac)).verify(&tampered, &lookup, at), Err(CommandError::BadSignature));
}

#[test]
fn the_result_and_the_fetch_carry_the_same_bytes() {
    let v = vectors();
    let mac: [u8; 65] = hex_of(&v, "macPublic").try_into().unwrap();
    let raw = hex(v["result"].as_str().unwrap());
    assert_eq!(raw.len(), 97, "command ID ‖ outcome ‖ signature");
    let result = CommandResult { command_id: id32(&raw[..32]), outcome: outcome(raw[32]), signature: raw[33..].try_into().unwrap() };
    assert_eq!(result.encoded(), raw);
    assert!(verifies(&mac, &result_data(&sha256(&mac), &result.command_id, result.outcome), &result.signature), "the Mac signed the result");

    let message = hex_of(&v["fetch"], "message");
    assert!(verifies(&mac, &message, &hex_of(&v["fetch"], "signature")));
    let f = length_prefixed::decode(&message, 6).unwrap();
    assert_eq!(f[0], b"agentstoz.screen-control/v1 push fetch");
    let devices: Vec<[u8; 32]> = f[2].chunks(32).map(id32).collect();
    let results: Vec<CommandResult> = f[3]
        .chunks(97)
        .map(|r| CommandResult { command_id: id32(&r[..32]), outcome: outcome(r[32]), signature: r[33..].try_into().unwrap() })
        .collect();
    let rebuilt = fetch(&mac, &devices, &results, v["issuedAt"].as_u64().unwrap(), Some(hex_of(&v, "nonce").try_into().unwrap())).unwrap();
    assert_eq!(rebuilt, message);
}

/// Signing here with the vectors' fixed Mac scalar gives messages the Mac's own checks accept.
#[test]
fn messages_signed_here_verify_with_the_mac_key() {
    use agentstoz_screen_community::access::{AccessError, Signer};
    use p256::ecdsa::signature::Signer as _;
    struct Fixed(p256::ecdsa::SigningKey);
    impl Signer for Fixed {
        fn public_key(&self) -> [u8; 65] {
            self.0.verifying_key().to_encoded_point(false).as_bytes().try_into().unwrap()
        }
        fn sign(&self, m: &[u8]) -> Result<[u8; 64], AccessError> {
            let s: p256::ecdsa::Signature = self.0.sign(m);
            Ok(s.to_bytes().into())
        }
    }
    let v = vectors();
    let signer = Fixed(p256::ecdsa::SigningKey::from_slice(&hex_of(&v, "macScalar")).unwrap());
    assert_eq!(signer.public_key().to_vec(), hex_of(&v, "macPublic"));
    let id = id32(&hex_of(&v["command"], "id"));
    let result = CommandResult::make(id, Outcome::Applied, &signer).unwrap();
    assert!(verifies(&signer.public_key(), &result_data(&sha256(&signer.public_key()), &id, Outcome::Applied), &result.signature));
}
