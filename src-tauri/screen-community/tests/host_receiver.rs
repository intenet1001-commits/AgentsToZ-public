//! The receiving side's rules, against replies signed here with the fixture issuer's seed (the same seed
//! make-access-fixture.ts uses, so the issuer key is the committed one):
//! - a safety round with no watcher refuses to open (`SAFETY_NO_WATCHER`), with no exception;
//! - admission decides view or control from the controller's (or its use session's) scopes and this host's;
//! - host results are signed by the host key.

use agentstoz_screen_community::access::*;
use agentstoz_screen_community::handshake::*;
use agentstoz_screen_community::host::{Binding, HostHandshake, NonceCache};
use agentstoz_screen_community::safety::*;
use agentstoz_screen_community::value::{b64, unb64};
use agentstoz_screen_community::{length_prefixed, sha256};
use p256::ecdsa::signature::Signer as _;
use p256::ecdsa::{Signature, SigningKey};
use p256::SecretKey;
use serde_json::{json, Value};

const ORIGIN: &str = "https://agentstoz-screen-community.agentstoz-screen-community.workers.dev";
const ACTIVATION: &str = "60000000-0000-4000-8000-000000000001";

struct TestKey(SigningKey);
impl TestKey {
    fn seed(seed: &str) -> Self {
        TestKey(SigningKey::from_slice(&sha256(seed.as_bytes())).unwrap())
    }
    fn text(&self) -> String {
        b64(&self.public_key())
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

struct World {
    f: Value,
    authority: Authority,
    issuer: TestKey,
    t: u64,
    at: u64,
}

impl World {
    fn new() -> Self {
        let f: Value = serde_json::from_str(include_str!("fixtures/access-v2-fixture.json")).unwrap();
        let issuer = TestKey::seed("agentstoz access fixture issuer");
        assert_eq!(issuer.text(), f["keys"]["issuer"].as_str().unwrap(), "the fixture issuer's seed");
        let authority = Authority::new(ORIGIN, &issuer.text(), f["ids"]["profile"].as_str().unwrap()).unwrap();
        let at = f["now"].as_u64().unwrap();
        World { f, authority, issuer, t: at + 1_000, at }
    }
    fn sign(&self, kind: &str, request_id: &str, value: Value) -> Envelope {
        let bytes = serde_json::to_vec(&json!([2, kind, request_id, self.at, value])).unwrap();
        let signature = self.issuer.sign(&[RESPONSE_DOMAIN, &bytes].concat()).unwrap();
        Envelope { payload: b64(&bytes), signature: b64(&signature) }
    }
    fn body(&self, name: &str) -> Value {
        let bytes = unb64(self.f[name]["payload"].as_str().unwrap(), 65_536).unwrap();
        serde_json::from_slice::<Value>(&bytes).unwrap()[4].clone()
    }
    fn authorization(&self, body: Value) -> Authorization {
        let envelope = self.sign("authorization", "10000000-0000-4000-8000-0000000000aa", body);
        Reply::verify(&envelope, &self.authority, None, self.t).unwrap().authorization(&self.authority, self.t).unwrap()
    }
    /// The fixture's receiving desktop (receive.view, receive.control, desktop-trust) plays this PC.
    fn receiver(&self) -> Authorization {
        self.authorization(self.body("macAuthorization"))
    }
    fn mobile(&self) -> (Authorization, TestKey) {
        let mut body = self.body("authorization");
        body["enrollmentId"] = json!("70000000-0000-4000-8000-000000000001");
        body["deviceId"] = json!("70000000-0000-4000-8000-000000000002");
        body["deviceKind"] = json!("mobile");
        body["name"] = json!("휴대폰");
        body["hostPublicKey"] = json!(TestKey::seed("mobile host").text());
        body["publicKey"] = json!(TestKey::seed("mobile operation").text());
        body["biometricPublicKey"] = json!(TestKey::seed("mobile owner").text());
        body["capabilities"] = json!(["screen.view", "screen.control"]);
        (self.authorization(body), TestKey::seed("mobile use session"))
    }
    fn use_session(&self, mobile: &Authorization, key: &TestKey, capabilities: &[&str]) -> Envelope {
        self.sign(
            "session",
            "10000000-0000-4000-8000-0000000000bb",
            json!({
                "version": 1, "communityId": mobile.community_id, "enrollmentId": mobile.enrollment_id,
                "sessionId": "70000000-0000-4000-8000-000000000003", "publicKey": key.text(), "capabilities": capabilities,
                "revision": mobile.revision, "sequence": 1, "lastHumanAt": self.at, "idleExpiresAt": self.at + 3_600_000,
                "issuedAt": self.at, "expiresAt": self.at + 90_000,
            }),
        )
    }
}

fn watcher(n: u8) -> Watcher {
    Watcher {
        enrollment_id: format!("8000000{n}-0000-4000-8000-000000000001"),
        device_id: format!("8000000{n}-0000-4000-8000-000000000002"),
        host_public_key: TestKey::seed(&format!("watcher host {n}")).text(),
        operation_public_key: TestKey::seed(&format!("watcher operation {n}")).text(),
        key_epoch: 1,
        revision: 1,
        policy_digest: "ab".repeat(32),
        subscription_generation: format!("8000000{n}-0000-4000-8000-000000000003"),
        authorization_expires_at: 0,
        administrator: true,
    }
}

fn round(w: &World, own: &Authorization, request: &AccessRequest, watchers: &[Watcher], hash: Option<String>, nonce: Option<&str>) -> Envelope {
    let expires = w.at + 60_000;
    let rows: Vec<Value> = watchers
        .iter()
        .map(|x| {
            json!({
                "enrollmentId": x.enrollment_id, "deviceId": x.device_id, "hostPublicKey": x.host_public_key,
                "operationPublicKey": x.operation_public_key, "keyEpoch": x.key_epoch, "revision": x.revision,
                "policyDigest": x.policy_digest, "subscriptionGeneration": x.subscription_generation,
                "authorizationExpiresAt": w.at + 90_000, "administrator": x.administrator,
            })
        })
        .collect();
    let hash = hash.unwrap_or_else(|| watcher_hash(&own.community_id, &own.enrollment_id, ACTIVATION, &authorization_digest(own), watchers));
    w.sign(
        "safety-round",
        &request.id,
        json!({
            "version": 1, "receiver": w.body("macAuthorization"), "activationId": ACTIVATION, "pollRequestId": request.id,
            "pollNonce": nonce.unwrap_or(&request.nonce), "communityRevision": own.revision, "watcherSetHash": hash,
            "watchers": rows, "commands": [], "nextSequence": 0, "issuedAt": w.at, "expiresAt": expires,
        }),
    )
}

fn poll(w: &World, own: &Authorization) -> AccessRequest {
    let state = HostState { power: Power::Waiting, held: false, session: None, observation_sequence: 1 };
    poll_request(own, ACTIVATION, 0, Vec::new(), &state, w.t).unwrap()
}

#[test]
fn a_round_without_a_watcher_keeps_the_receiver_closed() {
    let w = World::new();
    let own = w.receiver();
    let request = poll(&w, &own);
    let verify = |envelope: &Envelope, ack: bool| Round::verify(envelope, &w.authority, &own, ACTIVATION, &request, w.t, ack);

    let empty = round(&w, &own, &request, &[], None, None);
    assert_eq!(verify(&empty, false).unwrap_err(), AccessError::Service("SAFETY_NO_WATCHER".into()), "genuine, current, and still closed");
    assert!(verify(&empty, true).unwrap().watchers.is_empty(), "only a result flush after turning off accepts it");

    let watched = verify(&round(&w, &own, &request, &[watcher(1)], None, None), false).unwrap();
    assert_eq!(watched.watchers.len(), 1);
    assert!(watched.expires_at <= w.at + 90_000);

    let forged_hash = round(&w, &own, &request, &[watcher(1)], Some("00".repeat(32)), None);
    assert_eq!(verify(&forged_hash, false).unwrap_err(), AccessError::InvalidSignature);
    let other_nonce = round(&w, &own, &request, &[watcher(1)], None, Some("AAAA"));
    assert!(verify(&other_nonce, false).is_err(), "bound to this poll");
    let mut tampered = round(&w, &own, &request, &[watcher(1)], None, None);
    tampered.signature = b64(&[1u8; 64]);
    assert_eq!(verify(&tampered, false).unwrap_err(), AccessError::InvalidSignature);
    let unsorted = round(&w, &own, &request, &[watcher(2), watcher(1)], None, None);
    assert!(verify(&unsorted, false).is_err(), "watchers come sorted by enrollment");
}

#[test]
fn the_poll_carries_six_arguments_and_opts_in_to_member_watchers() {
    let w = World::new();
    let own = w.receiver();
    let request = poll(&w, &own);
    let fields: Value = serde_json::from_slice(&request.bytes).unwrap();
    assert_eq!(fields[1], "receiver-safety-poll");
    assert_eq!(fields[5], own.enrollment_id.as_str());
    let args = fields[6].as_array().unwrap();
    assert_eq!(args.len(), 6);
    assert_eq!(args[5], true);
    assert_eq!(args[4], json!({"power": "waiting", "held": false, "observationSequence": 1, "session": null}));
    let unobserved = HostState { power: Power::On, held: false, session: None, observation_sequence: 0 };
    assert!(poll_request(&own, ACTIVATION, 0, Vec::new(), &unobserved, w.t).is_err(), "observation sequences start at 1");
}

#[test]
fn host_results_are_signed_by_the_host_key() {
    let w = World::new();
    let own = w.receiver();
    let host = TestKey::seed(w.f["seeds"]["macHost"].as_str().unwrap());
    let command = "90000000-0000-4000-8000-000000000001";
    let result = host_result(&own, ACTIVATION, command, Outcome::Ended, &host, w.t).unwrap();
    assert!(verify_host_result(&result, &own.host_public_key));
    assert!(!verify_host_result(&result, &own.public_key));
    assert_eq!(result_command_id(&result).as_deref(), Some(command));
    assert!(host_result(&own, ACTIVATION, command, Outcome::Ended, &TestKey::seed("other"), w.t).is_err());
}

fn hello(w: &World, own: &Authorization, controller: &Authorization, session: Option<&Envelope>, control: bool, nonce: u8) -> Vec<u8> {
    let _ = w;
    let ephemeral = SecretKey::from_slice(&sha256(&[nonce])).unwrap();
    length_prefixed::encode(&[
        HELLO_TAG.as_bytes(),
        own.device_id.as_bytes(),
        b"30000000-0000-4000-8000-000000000006",
        b"20000000-0000-4000-8000-000000000005",
        &controller.envelope.to_json(),
        &session.map(|s| s.to_json()).unwrap_or_default(),
        &[nonce; 32],
        &x963(&ephemeral.public_key()),
        &[control as u8],
    ])
}

fn binding() -> Binding {
    Binding::new("30000000-0000-4000-8000-000000000006", "20000000-0000-4000-8000-000000000005", "40000000-0000-4000-8000-000000000007").unwrap()
}

#[test]
fn admission_gives_control_only_when_asked_scoped_and_received() {
    let w = World::new();
    let own = w.receiver();
    let host = TestKey::seed(w.f["seeds"]["macHost"].as_str().unwrap());
    let desktop = w.authorization(w.body("authorization"));
    let replay = NonceCache::default();
    let responder = HostHandshake::new(&w.authority, &own, &host, &replay).unwrap();
    let ok = |_: &Authorization, _: Option<&UseSession>| Ok(());
    let admit = |hello: Vec<u8>| responder.respond(&hello, binding(), &ok, w.t).map(|(_, p)| p.admission);

    let a = admit(hello(&w, &own, &desktop, None, true, 1)).unwrap();
    assert!(a.can_control && a.desktop_trust && !a.is_mobile());
    let a = admit(hello(&w, &own, &desktop, None, false, 2)).unwrap();
    assert!(!a.can_control && a.desktop_trust, "view unless control was asked for");
    assert!(admit(hello(&w, &own, &desktop, None, true, 1)).is_err(), "a repeated nonce");

    let mut no_trust = w.body("authorization");
    no_trust["capabilities"] = json!(["screen.view", "screen.control"]);
    let a = admit(hello(&w, &own, &w.authorization(no_trust), None, true, 3)).unwrap();
    assert!(a.can_control && !a.desktop_trust, "the session plan then keeps a desktop without trust to viewing");

    let (mobile, session_key) = w.mobile();
    let view_only = w.use_session(&mobile, &session_key, &["screen.view"]);
    let a = admit(hello(&w, &own, &mobile, Some(&view_only), true, 4)).unwrap();
    assert!(a.is_mobile() && !a.can_control && !a.desktop_trust, "the use session's scopes, not the enrollment's, decide");
    let control = w.use_session(&mobile, &session_key, &["screen.view", "screen.control"]);
    let a = admit(hello(&w, &own, &mobile, Some(&control), true, 5)).unwrap();
    assert!(a.can_control && a.use_session.is_some());
    assert!(admit(hello(&w, &own, &mobile, None, true, 6)).is_err(), "a phone needs its use session");
    assert!(admit(hello(&w, &own, &desktop, Some(&control), true, 7)).is_err(), "a desktop sends none");

    let refused = |_: &Authorization, _: Option<&UseSession>| Err(AccessError::Service("NOT_A_MEMBER".into()));
    assert!(responder.respond(&hello(&w, &own, &desktop, None, true, 8), binding(), &refused, w.t).is_err(), "nothing is signed for a refused peer");
    let mut elsewhere = hello(&w, &own, &desktop, None, true, 9);
    let fields = length_prefixed::decode(&elsewhere, 9).unwrap();
    let mut fields: Vec<&[u8]> = fields.iter().map(|f| f.as_slice()).collect();
    fields[1] = desktop.device_id.as_bytes();
    elsewhere = length_prefixed::encode(&fields);
    assert!(admit(elsewhere).is_err(), "a hello for another device");

    let mut viewer_only = w.body("macAuthorization");
    viewer_only["capabilities"] = json!(["screen.view", "screen.control", "screen.desktop-trust"]);
    let not_a_receiver = w.authorization(viewer_only);
    assert!(HostHandshake::new(&w.authority, &not_a_receiver, &host, &replay)
        .unwrap()
        .respond(&hello(&w, &not_a_receiver, &desktop, None, true, 10), binding(), &ok, w.t)
        .is_err(), "a host without screen.receive.view admits no one");
    assert!(HostHandshake::new(&w.authority, &own, &TestKey::seed("other"), &replay).is_err(), "only the host key answers");
}

// MARK: - The service: no watcher, no relay

mod service {
    use super::*;
    use agentstoz_screen_community::media::SessionEndReason;
    use agentstoz_screen_community::net::now_ms;
    use agentstoz_screen_community::phone_watch::PhoneWatch;
    use agentstoz_screen_community::phones::{Phone, Registry, LIFETIME_MS};
    use agentstoz_screen_community::push::{Client, PushError, Transport, WATCH_WINDOW_MS};
    use agentstoz_screen_community::receiver::*;
    use agentstoz_screen_community::session::{Injector, PhysicalInput, Screen};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    /// The issuer, answering at the real time with the fixture bodies re-issued now.
    struct FakeIssuer {
        w: World,
        at: u64,
        watchers: bool,
        polls: AtomicUsize,
    }

    impl FakeIssuer {
        fn retimed(&self, mut body: Value) -> Value {
            body["issuedAt"] = json!(self.at);
            body["expiresAt"] = json!(self.at + 90_000);
            body
        }
        fn sign(&self, kind: &str, id: &str, value: Value) -> Envelope {
            let bytes = serde_json::to_vec(&json!([2, kind, id, self.at, value])).unwrap();
            let signature = self.w.issuer.sign(&[RESPONSE_DOMAIN, &bytes].concat()).unwrap();
            Envelope { payload: b64(&bytes), signature: b64(&signature) }
        }
        fn mobile_body(&self) -> Value {
            let mut body = self.retimed(self.w.body("authorization"));
            body["enrollmentId"] = json!("70000000-0000-4000-8000-000000000001");
            body["deviceId"] = json!("70000000-0000-4000-8000-000000000002");
            body["deviceKind"] = json!("mobile");
            body["name"] = json!("관리자 휴대폰");
            body["hostPublicKey"] = json!(TestKey::seed("mobile host").text());
            body["publicKey"] = json!(TestKey::seed("mobile operation").text());
            body["biometricPublicKey"] = json!(TestKey::seed("mobile owner").text());
            body["capabilities"] = json!(["screen.view", "screen.control"]);
            body
        }
        fn verified(&self, body: Value) -> Authorization {
            let e = self.sign("authorization", "10000000-0000-4000-8000-0000000000cc", body);
            Reply::verify(&e, &self.w.authority, None, self.at).unwrap().authorization(&self.w.authority, self.at).unwrap()
        }
    }

    impl Access for FakeIssuer {
        fn send(&self, request: &AccessRequest) -> Result<Reply, AccessError> {
            let f: Value = serde_json::from_slice(&request.bytes).unwrap();
            let (op, id) = (f[1].as_str().unwrap(), f[2].as_str().unwrap());
            let receiver = self.retimed(self.w.body("macAuthorization"));
            let reply = match op {
                "receiver-status" => self.sign("authorization", id, receiver),
                "receiver-directory" => self.sign("directory", id, json!([self.retimed(self.w.body("authorization")), receiver, self.mobile_body()])),
                "receiver-safety-poll" => {
                    self.polls.fetch_add(1, Ordering::SeqCst);
                    let own = self.verified(receiver.clone());
                    let activation = f[6][1].as_str().unwrap();
                    let mobile = self.verified(self.mobile_body());
                    let watchers = if self.watchers {
                        vec![Watcher {
                            enrollment_id: mobile.enrollment_id.clone(),
                            device_id: mobile.device_id.clone(),
                            host_public_key: mobile.host_public_key.clone(),
                            operation_public_key: mobile.public_key.clone(),
                            key_epoch: mobile.key_epoch,
                            revision: mobile.revision,
                            policy_digest: authorization_digest(&mobile),
                            subscription_generation: "80000000-0000-4000-8000-000000000003".into(),
                            authorization_expires_at: mobile.expires_at,
                            administrator: true,
                        }]
                    } else {
                        vec![]
                    };
                    let rows: Vec<Value> = watchers
                        .iter()
                        .map(|x| {
                            json!({
                                "enrollmentId": x.enrollment_id, "deviceId": x.device_id, "hostPublicKey": x.host_public_key,
                                "operationPublicKey": x.operation_public_key, "keyEpoch": x.key_epoch, "revision": x.revision,
                                "policyDigest": x.policy_digest, "subscriptionGeneration": x.subscription_generation,
                                "authorizationExpiresAt": x.authorization_expires_at, "administrator": x.administrator,
                            })
                        })
                        .collect();
                    let hash = watcher_hash(&own.community_id, &own.enrollment_id, activation, &authorization_digest(&own), &watchers);
                    self.sign(
                        "safety-round",
                        id,
                        json!({
                            "version": 1, "receiver": receiver, "activationId": activation, "pollRequestId": id,
                            "pollNonce": f[4], "communityRevision": own.revision, "watcherSetHash": hash, "watchers": rows,
                            "commands": [], "nextSequence": 0, "issuedAt": self.at, "expiresAt": self.at + 60_000,
                        }),
                    )
                }
                other => panic!("unexpected {other}"),
            };
            Reply::verify(&reply, &self.w.authority, Some(&request.id), now_ms())
        }
    }

    struct NoScreen;
    impl Platform for NoScreen {
        fn screen(&self, _: u8) -> Result<Box<dyn Screen>, ()> {
            Err(())
        }
        fn injector(&self, _: u8) -> Box<dyn Injector> {
            unreachable!("no session in these tests")
        }
        fn physical(&self) -> Arc<dyn PhysicalInput> {
            unreachable!("no session in these tests")
        }
        fn interrupted(&self) -> Option<SessionEndReason> {
            None
        }
    }

    fn start(watchers: bool) -> (Service, Arc<FakeIssuer>, Arc<AtomicUsize>, Arc<Receiver>) {
        start_with(watchers, None)
    }

    /// The push relay as the QR phones' round sees it: `watching` for this PC, no commands.
    struct FakePush {
        watching: u64,
        fetches: Arc<AtomicUsize>,
    }
    impl Transport for FakePush {
        fn post(&self, body: &[u8]) -> Result<(u16, Vec<u8>), PushError> {
            let v: Value = serde_json::from_slice(body).unwrap();
            assert_eq!(v["type"], "fetch", "nothing else goes out without a session");
            self.fetches.fetch_add(1, Ordering::SeqCst);
            Ok((200, serde_json::to_vec(&json!({ "commands": [], "watching": self.watching })).unwrap()))
        }
    }

    fn qr_phone(registered_at: u64) -> Phone {
        Phone { public_key: TestKey::seed("qr phone").public_key(), name: "QR 폰".into(), model: "iPhone16,2".into(), attestation_key_id: vec![1; 32], registered_at, last_connected_at: None }
    }

    fn host_key(w: &World) -> Arc<dyn Signer + Send + Sync> {
        Arc::new(Locked(Mutex::new(TestKey::seed(w.f["seeds"]["macHost"].as_str().unwrap()))))
    }

    fn phone_watch(w: &World, phones: &[Phone], watching: u64) -> (Arc<PhoneWatch>, Arc<AtomicUsize>) {
        let host = host_key(w);
        let registry = Arc::new(Registry::open(None, host.clone()).unwrap());
        for p in phones {
            registry.add(p.clone()).unwrap();
        }
        let fetches = Arc::new(AtomicUsize::new(0));
        let client = Client { transport: Box::new(FakePush { watching, fetches: fetches.clone() }) };
        (Arc::new(PhoneWatch::new(registry, client, host, "2호 PC")), fetches)
    }

    /// Rule ②: a QR registration still in use (90 days) and a push round in the last 90 s with `watching ≥ 1`.
    #[test]
    fn rule_two_decision_table() {
        let w = World::new();
        let t = 1_800_000_000_000u64;
        let none = &mut |_: &agentstoz_screen_community::push::Command| unreachable!("no command");
        // (phones, watching reported, checked at, expected)
        let cases: &[(&[Phone], u64, u64, bool, &str)] = &[
            (&[], 1, t, false, "no registered phone: the relay's count is clamped to the 0 phones named"),
            (&[qr_phone(t)], 0, t, false, "registered but nobody holds a token: no watcher"),
            (&[qr_phone(t)], 1, t, true, "registered and watching"),
            (&[qr_phone(t)], 1, t + WATCH_WINDOW_MS - 1, true, "still inside 90 s"),
            (&[qr_phone(t)], 1, t + WATCH_WINDOW_MS, false, "90 s without an answered round closes it"),
            (&[qr_phone(t - LIFETIME_MS + 1)], 1, t, true, "the last moment of the 90 days"),
        ];
        for (phones, watching, at, expected, why) in cases {
            let (watch, _) = phone_watch(&w, phones, *watching);
            watch.round(none, t).unwrap();
            assert_eq!(watch.open(*at), *expected, "{why}");
        }
        // Expired at the round: not named, so not counted, whatever the relay says.
        let (watch, fetches) = phone_watch(&w, &[qr_phone(t - LIFETIME_MS)], 1);
        watch.round(none, t).unwrap();
        assert!(!watch.open(t), "a registration of 90 days ago is over");
        assert_eq!(fetches.load(Ordering::SeqCst), 0, "with no phone in use the relay is not asked");
        // Expired after a watching round: the registration check fails on its own.
        let (watch, _) = phone_watch(&w, &[qr_phone(t - LIFETIME_MS + 10)], 1);
        watch.round(none, t).unwrap();
        assert!(watch.open(t + 9) && !watch.open(t + 10), "the 90th day ends rule ② even inside 90 s");
        // A failed round leaves the earlier one to run out; it never refreshes it.
        let (watch, _) = phone_watch(&w, &[qr_phone(t)], 1);
        watch.round(none, t).unwrap();
        watch.liveness.note_round(1, 0, t + 1_000);
        assert!(!watch.open(t + 1_000), "a later round with watching = 0 closes it at once");
    }

    fn start_with(watchers: bool, phones: Option<Arc<PhoneWatch>>) -> (Service, Arc<FakeIssuer>, Arc<AtomicUsize>, Arc<Receiver>) {
        let issuer = Arc::new(FakeIssuer { w: World::new(), at: now_ms(), watchers, polls: AtomicUsize::new(0) });
        let w = &issuer.w;
        let host = host_key(w);
        let enrollment = Enrollment {
            community_id: w.f["ids"]["community"].as_str().unwrap().into(),
            enrollment_id: w.f["ids"]["macEnrollment"].as_str().unwrap().into(),
        };
        let authority = Authority::new(ORIGIN, &w.issuer.text(), w.f["ids"]["profile"].as_str().unwrap()).unwrap();
        let receiver = Arc::new(Receiver::new(authority, enrollment, host, issuer.clone(), Store::open(None).unwrap()));
        let opened = Arc::new(AtomicUsize::new(0));
        let count = opened.clone();
        let opener: RelayOpener = Box::new(move |_, _| {
            count.fetch_add(1, Ordering::SeqCst);
            Err(AccessError::Service("TEST_RELAY".into()))
        });
        (Service::start_with_phones(receiver.clone(), Arc::new(NoScreen), opener, phones), issuer, opened, receiver)
    }

    #[test]
    fn a_watching_qr_phone_opens_the_relay_without_a_community_watcher() {
        let w = World::new();
        let (watch, fetches) = phone_watch(&w, &[qr_phone(now_ms())], 1);
        let (service, _, opened, _) = start_with(false, Some(watch));
        wait_for(&service, Phase::NoWatcher);
        let until = Instant::now() + Duration::from_secs(5);
        while opened.load(Ordering::SeqCst) == 0 {
            assert!(Instant::now() < until, "the relay was never opened");
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(service.status().phone_watching);
        assert!(fetches.load(Ordering::SeqCst) >= 1);
        service.stop();
    }

    #[test]
    fn a_qr_phone_nobody_watches_opens_nothing() {
        let w = World::new();
        let (watch, fetches) = phone_watch(&w, &[qr_phone(now_ms())], 0);
        let (service, _, opened, _) = start_with(false, Some(watch));
        wait_for(&service, Phase::NoWatcher);
        let until = Instant::now() + Duration::from_secs(5);
        while fetches.load(Ordering::SeqCst) == 0 {
            assert!(Instant::now() < until, "the push round never ran");
            std::thread::sleep(Duration::from_millis(20));
        }
        std::thread::sleep(Duration::from_millis(500));
        assert_eq!(opened.load(Ordering::SeqCst), 0, "no relay without a watcher");
        assert!(!service.status().phone_watching);
        service.stop();
    }

    #[test]
    fn an_expired_qr_phone_opens_nothing_even_when_the_relay_says_watching() {
        let w = World::new();
        let (watch, _) = phone_watch(&w, &[qr_phone(now_ms() - LIFETIME_MS)], 1);
        let (service, _, opened, _) = start_with(false, Some(watch));
        wait_for(&service, Phase::NoWatcher);
        std::thread::sleep(Duration::from_millis(700));
        assert_eq!(opened.load(Ordering::SeqCst), 0);
        service.stop();
    }

    fn wait_for(service: &Service, phase: Phase) {
        let until = Instant::now() + Duration::from_secs(10);
        while service.status().phase != phase {
            assert!(Instant::now() < until, "still {:?}", service.status().phase);
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn without_a_watcher_sharing_stays_closed_and_never_opens_the_relay() {
        let (service, issuer, opened, receiver) = start(false);
        wait_for(&service, Phase::NoWatcher);
        std::thread::sleep(Duration::from_millis(500));
        assert_eq!(opened.load(Ordering::SeqCst), 0, "no relay without a watcher");
        assert_eq!(issuer.polls.load(Ordering::SeqCst), 1);
        assert_eq!(receiver.store.read().observation_sequence, 1, "the observation was recorded before the poll went out");
        service.stop();
        assert_eq!(receiver.store.read().activation.map(|a| a.enabled), Some(false), "turning off ends the activation");
    }

    #[test]
    fn a_watched_round_opens_the_relay() {
        let (service, _, opened, _) = start(true);
        wait_for(&service, Phase::Ready);
        assert_eq!(service.status().watchers, 1);
        let until = Instant::now() + Duration::from_secs(5);
        while opened.load(Ordering::SeqCst) == 0 {
            assert!(Instant::now() < until, "the relay was never opened");
            std::thread::sleep(Duration::from_millis(20));
        }
        service.stop();
    }
}
