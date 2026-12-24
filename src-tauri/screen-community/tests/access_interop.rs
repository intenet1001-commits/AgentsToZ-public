//! Interop with the real Worker code. `fixtures/access-v2-fixture.json` holds replies signed by the Worker's own
//! `accessSigned` (make-access-fixture.ts); Rust must accept them exactly. `fixtures/rust-signed.json` holds requests
//! and a relay bind proof signed here; tests/community-access-interop.test.ts checks them with the Worker's
//! `readAccessRequest`/`checkAccessProof`. Regenerate the Rust side only on a deliberate change:
//! AGENTSTOZ_WRITE_ACCESS_INTEROP=1 cargo test.

use agentstoz_screen_community::access::*;
use agentstoz_screen_community::channel::{RecordType, Role, SecureChannel};
use agentstoz_screen_community::client::{ClientHandshake, HandshakeFailure};
use agentstoz_screen_community::handshake::*;
use agentstoz_screen_community::relay::bind_proof;
use agentstoz_screen_community::value::b64;
use agentstoz_screen_community::{length_prefixed, sha256, COMMUNITY_VERSION};
use p256::ecdsa::signature::Signer as _;
use p256::ecdsa::{Signature, SigningKey};
use p256::SecretKey;
use serde_json::{json, Value};

const ORIGIN: &str = "https://agentstoz-screen-community.agentstoz-screen-community.workers.dev";

struct TestKey(SigningKey);
impl TestKey {
    fn seed(seed: &str) -> Self {
        TestKey(SigningKey::from_slice(&sha256(seed.as_bytes())).unwrap())
    }
}
impl Signer for TestKey {
    fn public_key(&self) -> [u8; 65] {
        self.0.verifying_key().to_encoded_point(false).as_bytes().try_into().unwrap()
    }
    fn sign(&self, message: &[u8]) -> Result<[u8; 64], AccessError> {
        let signature: Signature = self.0.sign(message);
        Ok(signature.to_bytes().into())
    }
}

fn fixture() -> Value {
    serde_json::from_str(include_str!("fixtures/access-v2-fixture.json")).unwrap()
}
fn envelope(v: &Value) -> Envelope {
    Envelope::from_value(v).unwrap()
}
fn s<'a>(v: &'a Value, path: &[&str]) -> &'a str {
    path.iter().fold(v, |v, k| &v[*k]).as_str().unwrap()
}
fn authority(f: &Value) -> Authority {
    Authority::new(ORIGIN, s(f, &["keys", "issuer"]), s(f, &["ids", "profile"])).unwrap()
}
fn now(f: &Value) -> u64 {
    f["now"].as_u64().unwrap() + 1_000
}

#[test]
fn rust_accepts_the_workers_signed_replies() {
    let f = fixture();
    let (a, t) = (authority(&f), now(&f));
    let own = Reply::verify(&envelope(&f["authorization"]), &a, Some(s(&f, &["ids", "authorizationRequest"])), t)
        .unwrap()
        .authorization(&a, t)
        .unwrap();
    assert_eq!(own.device_id, s(&f, &["ids", "winDevice"]));
    assert_eq!(own.public_key, s(&f, &["keys", "windows", "operation"]));
    assert_eq!((own.version, own.authentication_policy.as_deref()), (1, None));

    let members = Reply::verify(&envelope(&f["directory"]), &a, Some(s(&f, &["ids", "directoryRequest"])), t)
        .unwrap()
        .directory(&a, s(&f, &["ids", "community"]), t)
        .unwrap();
    assert_eq!(members.len(), 2);
    assert_eq!(members[1].authentication_policy.as_deref(), Some(MACOS_OWNER_PRESENCE_POLICY));
    assert!(desktop_trust(&own, &members[1]));

    let ticket = Reply::verify(&envelope(&f["ticket"]), &a, Some(s(&f, &["ids", "ticketRequest"])), t)
        .unwrap()
        .screen_client_ticket(&own, s(&f, &["ids", "connection"]), t)
        .unwrap();
    assert!(ticket.authorization_header().starts_with("AgentsToZ "));
    assert!(Reply::verify(&envelope(&f["ticket"]), &a, None, t).unwrap().screen_client_ticket(&own, s(&f, &["ids", "winDevice"]), t).is_err());

    assert_eq!(
        Reply::verify(&envelope(&f["error"]), &a, Some(s(&f, &["ids", "errorRequest"])), t).unwrap_err(),
        AccessError::Service("NOT_AUTHORIZED".into())
    );
}

#[test]
fn tampered_stale_or_misdirected_replies_are_refused() {
    let f = fixture();
    let (a, t) = (authority(&f), now(&f));
    let good = envelope(&f["authorization"]);
    let mut tampered = good.clone();
    tampered.signature = b64(&[0u8; 64]);
    assert_eq!(Reply::verify(&tampered, &a, None, t).unwrap_err(), AccessError::InvalidSignature);
    assert_eq!(Reply::verify(&good, &a, Some(s(&f, &["ids", "ticketRequest"])), t).unwrap_err(), AccessError::WrongRequest);
    let reply = Reply::verify(&good, &a, None, t).unwrap();
    assert_eq!(reply.authorization(&a, f["now"].as_u64().unwrap() + 90_000).unwrap_err(), AccessError::Expired);
    let other = Authority::new(ORIGIN, s(&f, &["keys", "mac", "host"]), s(&f, &["ids", "profile"])).unwrap();
    assert_eq!(Reply::verify(&good, &other, None, t).unwrap_err(), AccessError::InvalidSignature);
}

/// The Mac's `CommunityScreenHostHandshake.respond` and `CommunityScreenPending.confirm`, written out here.
struct TestHost {
    hash: [u8; 32],
    keys: SessionKeys,
}
impl TestHost {
    fn respond(hello: &[u8], receiver_envelope: &[u8], host_connection: &str, host: &TestKey) -> (Vec<u8>, Self) {
        let fields = length_prefixed::decode(hello, 9).unwrap();
        assert_eq!(fields[0], HELLO_TAG.as_bytes());
        assert_eq!(fields[5], b"", "a desktop sends no use session");
        let ephemeral = SecretKey::from_slice(&sha256(b"interop host ephemeral")).unwrap();
        let header = length_prefixed::encode(&[
            ANSWER_TAG.as_bytes(),
            receiver_envelope,
            &[7u8; NONCE_SIZE],
            &x963(&ephemeral.public_key()),
            host_connection.as_bytes(),
            &sha256(hello),
        ]);
        let hash = transcript_hash(hello, &header);
        let labels = Labels::new(COMMUNITY_VERSION);
        let keys = SessionKeys::derive(&shared_secret(&ephemeral, &ephemeral_public_key(&fields[7]).unwrap()), &hash, &labels);
        let proof = host.sign(&[labels.mac_signature.as_slice(), &hash].concat()).unwrap();
        (length_prefixed::encode(&[header.as_slice(), &proof, &confirmation(&keys.mac_confirm, &hash, &proof)]), TestHost { hash, keys })
    }
    fn confirm(self, finish: &[u8], controller_key: &str) -> SecureChannel {
        let fields = length_prefixed::decode(finish, 3).unwrap();
        assert_eq!(fields[0], FINISH_TAG.as_bytes());
        let labels = Labels::new(COMMUNITY_VERSION);
        let key = agentstoz_screen_community::value::key(controller_key).unwrap();
        assert!(verify(&key, &[labels.device_signature.as_slice(), &self.hash].concat(), &fields[1]));
        assert!(confirmation_is_valid(&fields[2], &self.keys.device_confirm, &self.hash, &fields[1]));
        SecureChannel::new(Role::Mac, &self.keys.mac_to_device, &self.keys.device_to_mac, COMMUNITY_VERSION)
    }
}

#[test]
fn a_windows_viewer_completes_protocol_6_with_a_mac_receiver() {
    let f = fixture();
    let (a, t) = (authority(&f), now(&f));
    let own = Reply::verify(&envelope(&f["authorization"]), &a, None, t).unwrap().authorization(&a, t).unwrap();
    let mac_auth = Reply::verify(&envelope(&f["macAuthorization"]), &a, None, t).unwrap().authorization(&a, t).unwrap();
    let (operation, mac_host) = (TestKey::seed(s(&f, &["seeds", "windowsOperation"])), TestKey::seed(s(&f, &["seeds", "macHost"])));
    assert_eq!(b64(&operation.public_key()), own.public_key);
    assert_eq!(b64(&mac_host.public_key()), mac_auth.host_public_key);

    let (channel_id, client_conn, host_conn) =
        ("30000000-0000-4000-8000-000000000006", s(&f, &["ids", "connection"]), "40000000-0000-4000-8000-000000000007");
    let client = ClientHandshake::new(&a, &own, &mac_auth, &operation, channel_id, client_conn, true, t).unwrap();
    let hello = client.hello.clone();
    let hello_fields = length_prefixed::decode(&hello, 9).unwrap();
    assert_eq!(hello_fields[1], mac_auth.device_id.as_bytes());
    assert_eq!(hello_fields[2], channel_id.as_bytes());
    assert_eq!(hello_fields[3], client_conn.as_bytes());
    assert_eq!(Envelope::from_json(&hello_fields[4]).unwrap(), own.envelope);
    assert_eq!(hello_fields[8], [1]);

    let (answer, host) = TestHost::respond(&hello, &mac_auth.envelope.to_json(), host_conn, &mac_host);
    let (finish, mut device, admission) = client.finish(&answer, host_conn, &a, &operation, t).unwrap();
    assert!(admission.desktop_trust && admission.can_control);
    let mut mac = host.confirm(&finish, &own.public_key);
    let frame = mac.seal(RecordType::Video, b"keyframe").unwrap();
    assert_eq!(device.open(&frame).unwrap(), (RecordType::Video, b"keyframe".to_vec()));
    let input = device.seal(RecordType::Input, b"click").unwrap();
    assert_eq!(mac.open(&input).unwrap(), (RecordType::Input, b"click".to_vec()));
}

#[test]
fn the_viewer_refuses_a_substituted_receiver_or_connection() {
    let f = fixture();
    let (a, t) = (authority(&f), now(&f));
    let own = Reply::verify(&envelope(&f["authorization"]), &a, None, t).unwrap().authorization(&a, t).unwrap();
    let mac_auth = Reply::verify(&envelope(&f["macAuthorization"]), &a, None, t).unwrap().authorization(&a, t).unwrap();
    let operation = TestKey::seed(s(&f, &["seeds", "windowsOperation"]));
    let ids = ("30000000-0000-4000-8000-000000000006", s(&f, &["ids", "connection"]), "40000000-0000-4000-8000-000000000007");
    let start = || ClientHandshake::new(&a, &own, &mac_auth, &operation, ids.0, ids.1, true, t).unwrap();

    // Signed by a key other than the receiver's host key.
    let client = start();
    let (answer, _) = TestHost::respond(&client.hello, &mac_auth.envelope.to_json(), ids.2, &operation);
    assert_eq!(client.finish(&answer, ids.2, &a, &operation, t).unwrap_err(), HandshakeFailure::BadSignature);
    // The relay reports a different host connection than the answer binds.
    let client = start();
    let (answer, _) = TestHost::respond(&client.hello, &mac_auth.envelope.to_json(), ids.2, &TestKey::seed(s(&f, &["seeds", "macHost"])));
    assert_eq!(client.finish(&answer, ids.1, &a, &operation, t).unwrap_err(), HandshakeFailure::BadSignature);
    // A signer that is not this enrollment's operation key cannot start.
    assert!(ClientHandshake::new(&a, &own, &mac_auth, &TestKey::seed("other"), ids.0, ids.1, true, t).is_err());
}

#[test]
fn rust_signed_requests_match_the_committed_fixture() {
    let f = fixture();
    let (a, t) = (authority(&f), f["now"].as_u64().unwrap());
    let operation = TestKey::seed(s(&f, &["seeds", "windowsOperation"]));
    let (enrollment, community, connection) = (s(&f, &["ids", "winEnrollment"]), s(&f, &["ids", "community"]), s(&f, &["ids", "connection"]));
    let request = |op: &str, args: Vec<Value>, n: u8| {
        let r = AccessRequest::with(op, Some(enrollment), args, t, format!("50000000-0000-4000-8000-00000000000{n}"), [n; 32]).unwrap();
        r.signed(&operation).unwrap().to_value()
    };
    let own = Reply::verify(&envelope(&f["authorization"]), &a, None, t + 1).unwrap().authorization(&a, t + 1).unwrap();
    let ticket = Reply::verify(&envelope(&f["ticket"]), &a, None, t + 1).unwrap().screen_client_ticket(&own, connection, t + 1).unwrap();
    let challenge = b64(&[9u8; 32]);
    let computed = json!({
        "description": "Requests and a relay bind proof signed by the Rust crate (RFC 6979, so stable). Checked by tests/community-access-interop.test.ts.",
        "now": t,
        "operationKey": own.public_key,
        "authorization": request("authorization", vec![json!(community)], 1),
        "directory": request("directory", vec![json!(community), Value::Null], 2),
        "relayTicket": request("relay-ticket", vec![json!(community), json!("screen"), json!(connection), json!("client"), Value::Null], 3),
        "bind": {"ticketId": ticket.ticket_id, "connectionId": ticket.connection_id, "challenge": challenge,
                 "message": serde_json::from_str::<Value>(&bind_proof(&ticket, &challenge, &operation, t + 1).unwrap()).unwrap()},
    });
    if std::env::var("AGENTSTOZ_WRITE_ACCESS_INTEROP").as_deref() == Ok("1") {
        // Cargo runs this test from the current package directory even when the binary was cached.
        std::fs::write("tests/fixtures/rust-signed.json", serde_json::to_string_pretty(&computed).unwrap() + "\n").unwrap();
        return;
    }
    let stored: Value = serde_json::from_str(include_str!("fixtures/rust-signed.json")).unwrap();
    assert_eq!(stored, computed);
}

/// Same limits as the Worker's readAccessRequest: six arguments only for approve-management and receiver-safety-poll.
#[test]
fn argument_limits_match_the_worker() {
    let six = || vec![Value::Null; 6];
    assert!(AccessRequest::new("receiver-safety-poll", None, six(), 1).is_ok());
    assert!(AccessRequest::new("approve-management", None, six(), 1).is_ok());
    assert!(AccessRequest::new("directory", None, six(), 1).is_err());
    assert!(AccessRequest::new("receiver-safety-poll", None, vec![Value::Null; 7], 1).is_err());
}
