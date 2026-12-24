//! 「iPhone·iPad 직접 등록 · QR」 on this PC, against the phone's side of the exchange (`RegistrationClient`):
//! the invitation's layout (Registration.swift `RegistrationInvite` v2), one request per QR, the code's 120 s, the
//! privacy layer (RegistrationPrivacyTransport.swift) and the signed acknowledgement and approval.
//! The Swift tests have no fixed byte vectors for this exchange, so the layout is checked field by field.

use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use agentstoz_screen_community::access::{AccessError, Signer};
use agentstoz_screen_community::length_prefixed;
use agentstoz_screen_community::phone::*;
use agentstoz_screen_community::sha256;
use base64::Engine;
use p256::ecdsa::signature::Signer as _;
use p256::ecdsa::{Signature, SigningKey};

struct Key(SigningKey);
impl Signer for Key {
    fn public_key(&self) -> [u8; 65] {
        self.0.verifying_key().to_encoded_point(false).as_bytes().try_into().unwrap()
    }
    fn sign(&self, m: &[u8]) -> Result<[u8; 64], AccessError> {
        let s: Signature = self.0.sign(m);
        Ok(s.to_bytes().into())
    }
}

struct Pipe(Sender<Vec<u8>>, Receiver<Vec<u8>>);
impl Frames for Pipe {
    fn receive(&mut self) -> Result<Vec<u8>, PairError> {
        self.1.recv_timeout(Duration::from_secs(5)).map_err(|_| PairError::Closed)
    }
    fn send(&mut self, payload: &[u8]) -> Result<(), PairError> {
        self.0.send(payload.to_vec()).map_err(|_| PairError::Closed)
    }
}
fn pipes() -> (Pipe, Pipe) {
    let (a, b) = (channel(), channel());
    (Pipe(a.0, b.1), Pipe(b.0, a.1))
}

struct Trusting;
impl Attester for Trusting {
    fn verify(&self, attestation: &[u8], _: &[u8], _: &[u8; 32], _: u64) -> Result<(), String> {
        (attestation == b"attested").then_some(()).ok_or_else(|| "UNTRUSTED".into())
    }
}

fn host() -> Key {
    Key(SigningKey::from_slice(&[5; 32]).unwrap())
}

fn record(fp: [u8; 32], code: &Code) -> Record {
    let phone = Key(SigningKey::from_slice(&[6; 32]).unwrap());
    let invite = Invite::new(fp, code, "2호 PC", "PC2.local").unwrap();
    Record { mac_fingerprint: invite.mac_fingerprint, code_id: invite.code_id, device_key: phone.public_key(), device_name: "최천성의 iPhone".into(), device_model: "iPhone16,2".into() }
}

#[test]
fn the_invitation_is_version_two_with_nearby_services_and_no_relay() {
    let fp = sha256(&host().public_key());
    let code = Code::from_parts([0xab; 16], [0x11; 32]);
    let text = Invite::new(fp, &code, "2호 PC", "PC2.local").unwrap().text();
    let body = text.strip_prefix("agentstoz-screen:").unwrap();
    assert!(!body.contains('=') && !body.contains('+') && !body.contains('/'), "base64url without padding");
    let f = length_prefixed::decode(&base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(body).unwrap(), 14).unwrap();
    let expected: Vec<Vec<u8>> = vec![
        vec![0, 2],
        fp.to_vec(),
        vec![0xab; 16],
        vec![0x11; 32],
        "2호 PC".into(),
        "PC2.local".into(),
        vec![],
        vec![0, 0],
        vec![0, 0],
        format!("az-pair-{}", "ab".repeat(16)).into(),
        format!("az-screen-{}", fp[..12].iter().map(|b| format!("{b:02x}")).collect::<String>()).into(),
        vec![],
        vec![],
        vec![],
    ];
    assert_eq!(f, expected);
    let parsed = Invite::parse(&text).unwrap();
    assert_eq!((parsed.code().id, *parsed.code().qr_secret()), (code.id, *code.qr_secret()));
    assert!(Invite::new(fp, &code, "2호\u{202E} PC", "PC2.local").is_err(), "no bidi controls in a shown name");
    assert!(Invite::new(fp, &code, "2호 PC", "pc2.example.com").is_err(), "a .local host name only");
}

#[test]
fn a_phone_registers_through_the_privacy_layer_and_both_show_the_same_code() {
    let signer = host();
    let fp = sha256(&signer.public_key());
    let code = Code::generate();
    let window = Mutex::new(Window::new(Code::from_parts(code.id, *code.qr_secret()), fp, Instant::now()));
    let (phone_end, pc_end) = pipes();
    let phone_code = Code::from_parts(code.id, *code.qr_secret());
    let rec = record(fp, &code);
    let phone_rec = rec.clone();
    let phone = std::thread::spawn(move || {
        let mut frames = Private::new(phone_end, &phone_code, Role::Device);
        client::register(&mut frames, &phone_rec, &phone_code, b"attested", b"key id", &fp)
    });
    let pending = accept(Private::new(pc_end, &code, Role::Mac), &window, &Trusting, &signer, 0).unwrap();
    assert_eq!(pending.acceptance.record, rec);
    assert_eq!(pending.acceptance.attestation_key_id, b"key id");
    let shown_here = pending.acceptance.sas.clone();
    assert_eq!(shown_here.len(), 6);
    pending.approve(&signer).unwrap();
    let (shown_there, _approval) = phone.join().unwrap().unwrap();
    assert_eq!(shown_here, shown_there, "the person compares the same six digits");
    assert_eq!(shown_here, sas(&rec, &code));
    assert!(!window.lock().unwrap().is_open(Instant::now()), "one QR registers one device");
}

#[test]
fn refusing_reaches_the_phone_and_dropping_refuses() {
    for drop_it in [false, true] {
        let signer = host();
        let fp = sha256(&signer.public_key());
        let code = Code::generate();
        let window = Mutex::new(Window::new(Code::from_parts(code.id, *code.qr_secret()), fp, Instant::now()));
        let (mut phone_end, pc_end) = pipes();
        let phone_code = Code::from_parts(code.id, *code.qr_secret());
        let rec = record(fp, &code);
        let phone = std::thread::spawn(move || client::register(&mut phone_end, &rec, &phone_code, b"attested", b"k", &fp));
        let pending = accept(pc_end, &window, &Trusting, &signer, 0).unwrap();
        if drop_it {
            drop(pending);
        } else {
            pending.refuse();
        }
        assert_eq!(phone.join().unwrap().unwrap_err(), PairError::Refused);
    }
}

#[test]
fn a_wrong_secret_an_untrusted_app_or_an_old_code_is_refused_and_the_qr_is_used_up() {
    let signer = host();
    let fp = sha256(&signer.public_key());
    let code = Code::generate();
    let rec = record(fp, &code);
    let send = |window: &Mutex<Window>, proof_code: &Code, attestation: &[u8]| {
        let (mut phone_end, pc_end) = pipes();
        phone_end.send(&length_prefixed::encode(&[rec.encoded().as_slice(), &proof(&rec, proof_code), attestation, b"k"])).unwrap();
        accept(pc_end, window, &Trusting, &signer, 0).map(|_| ()).unwrap_err()
    };
    let fresh = || Mutex::new(Window::new(Code::from_parts(code.id, *code.qr_secret()), fp, Instant::now()));
    let other = Code::from_parts(code.id, [0x99; 32]);
    let window = fresh();
    assert_eq!(send(&window, &other, b"attested"), PairError::InvalidProof);
    assert_eq!(send(&window, &code, b"attested"), PairError::AlreadyUsed, "the first request that names the code uses it up");
    assert!(matches!(send(&fresh(), &code, b"jailbroken"), PairError::UntrustedApp(_)));
    let old = Mutex::new(Window::new(Code::from_parts(code.id, *code.qr_secret()), fp, Instant::now() - CODE_LIFETIME - Duration::from_secs(1)));
    assert_eq!(send(&old, &code, b"attested"), PairError::Expired, "120 s");
}

/// The window as the app runs it: a real local TCP listener, announced, one request, approval after comparison.
#[test]
fn the_qr_window_takes_one_phone_over_tcp() {
    use agentstoz_screen_community::qr::{QrHost, QrPhase};
    use std::sync::Arc;
    let signer: Arc<dyn Signer + Send + Sync> = Arc::new(host());
    let fp = sha256(&signer.public_key());
    let announced = Arc::new(Mutex::new(None));
    let seen = announced.clone();
    let announce: agentstoz_screen_community::qr::Announce = Box::new(move |service, port| {
        *seen.lock().unwrap() = Some((service.to_owned(), port));
        Ok(Box::new(()))
    });
    let qr = QrHost::open(fp, "2호 PC", "pc2.local", signer.clone(), Arc::new(Trusting), announce).unwrap();
    let invite = Invite::parse(&qr.text).unwrap();
    assert_eq!(announced.lock().unwrap().clone(), Some((invite.nearby_registration_service.clone(), qr.port)), "announced as the QR names it");
    assert_eq!(qr.phase(), QrPhase::Waiting);
    let code = invite.code();
    let rec = record(fp, &code);
    let port = qr.port;
    let phone = std::thread::spawn(move || {
        let stream = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        let mut frames = Private::new(Framed::new(stream, MAX_FRAME), &code, Role::Device);
        client::register(&mut frames, &rec, &code, b"attested", b"k", &fp)
    });
    let until = Instant::now() + Duration::from_secs(5);
    let sas_here = loop {
        if let QrPhase::Confirm { sas, device_name, .. } = qr.phase() {
            assert_eq!(device_name, "최천성의 iPhone");
            break sas;
        }
        assert!(Instant::now() < until, "no request arrived");
        std::thread::sleep(Duration::from_millis(20));
    };
    qr.take_request().unwrap().approve(&*signer).unwrap();
    assert_eq!(phone.join().unwrap().unwrap().0, sas_here);
    assert_eq!(qr.phase(), QrPhase::Closed, "one QR, one phone");
}

#[test]
fn closing_the_qr_window_refuses_a_waiting_phone() {
    use agentstoz_screen_community::qr::{QrHost, QrPhase};
    use std::sync::Arc;
    let signer: Arc<dyn Signer + Send + Sync> = Arc::new(host());
    let fp = sha256(&signer.public_key());
    let qr = QrHost::open(fp, "2호 PC", "pc2.local", signer, Arc::new(Trusting), Box::new(|_, _| Ok(Box::new(())))).unwrap();
    let code = Invite::parse(&qr.text).unwrap().code();
    let rec = record(fp, &code);
    let port = qr.port;
    let phone = std::thread::spawn(move || {
        let stream = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        let mut frames = Private::new(Framed::new(stream, MAX_FRAME), &code, Role::Device);
        client::register(&mut frames, &rec, &code, b"attested", b"k", &fp)
    });
    let until = Instant::now() + Duration::from_secs(5);
    while !matches!(qr.phase(), QrPhase::Confirm { .. }) {
        assert!(Instant::now() < until);
        std::thread::sleep(Duration::from_millis(20));
    }
    qr.close();
    assert_eq!(phone.join().unwrap().unwrap_err(), PairError::Refused);
    assert!(qr.take_request().is_none());
}

#[test]
fn the_privacy_layer_refuses_a_changed_or_replayed_frame() {
    let code = Code::generate();
    let (a, b) = pipes();
    let (tap_tx, tap_rx) = channel::<Vec<u8>>();
    let mut sender = Private::new(Pipe(tap_tx, a.1), &code, Role::Device);
    sender.send(b"first").unwrap();
    let frame = tap_rx.recv().unwrap();
    assert_eq!(frame.len(), 32 + 8 + 5 + 16, "salt ‖ counter ‖ ciphertext ‖ tag");
    assert_eq!(&frame[32..40], &0u64.to_be_bytes());
    let (feed, inbox) = channel();
    let mut receiver = Private::new(Pipe(b.0, inbox), &code, Role::Mac);
    let mut changed = frame.clone();
    changed[45] ^= 1;
    feed.send(changed).unwrap();
    assert_eq!(receiver.receive().unwrap_err(), PairError::BadFrame);
    let mut receiver = Private::new(Pipe(channel().0, { let (f, i) = channel(); f.send(frame.clone()).unwrap(); f.send(frame.clone()).unwrap(); i }), &code, Role::Mac);
    assert_eq!(receiver.receive().unwrap(), b"first");
    assert_eq!(receiver.receive().unwrap_err(), PairError::BadFrame, "the counter only moves forward");
    let mut same_role = Private::new(Pipe(channel().0, { let (f, i) = channel(); f.send(frame).unwrap(); i }), &code, Role::Device);
    assert_eq!(same_role.receive().unwrap_err(), PairError::BadFrame, "each direction has its own key");
}
