//! Notifications and remote stop through the push relay (`supabase/functions/screen-push`), as the Mac's
//! PushCommands.swift, PushRelay.swift and ScreenPush.swift, byte for byte.
//!
//! The relay only relays. This PC signs its polls, its notifications and each command's result with its host key
//! (the QR fingerprint); it acts on a command only when the phone key that signed it is in this PC's own registry,
//! unexpired, the command is fresh and new, and nothing newer happened here since it was sent. A command only ever
//! takes access away. Every poll also tells how many of the named phones hold a notification token for this PC
//! (`watching`, the phone's 「알림 받기」): that, within 90 seconds, is what lets a QR phone watch a Cloudflare connection.

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde_json::{json, Value};

use crate::access::{verify, AccessError, Signer};
use crate::length_prefixed;
use crate::phone::{is_display_safe_name, MAX_TEXT_BYTES};
use crate::sha256;
use crate::value::random_bytes;

/// `RemoteStopPoller.interval`.
pub const ROUND_INTERVAL: Duration = Duration::from_secs(30);
/// `PushLiveness.window`: one answered round with a phone keeps the push gate open this long.
pub const GATE_WINDOW_MS: u64 = 30 * 60 * 1000;
/// `PushLiveness.watchWindow`: the community watcher's own bound (at most 90 seconds).
pub const WATCH_WINDOW_MS: u64 = 90 * 1000;
/// `RemoteStopClock.skew`.
pub const SKEW_MS: u64 = 120 * 1000;
/// `PushWire.maxDevices`.
pub const MAX_DEVICES: usize = 16;
/// `ScreenPush.coalescing`.
pub const COALESCING_MS: u64 = 120 * 1000;

const BASE: &str = "agentstoz.screen-control/v1";

fn label(kind: &str) -> String {
    format!("{BASE} {kind}")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PushError {
    Malformed,
    WrongSigner,
    /// The relay refused: its error code.
    Rejected(u16, String),
    MalformedResponse,
    Unavailable,
    Signer(String),
}

impl From<AccessError> for PushError {
    fn from(e: AccessError) -> Self {
        match e {
            AccessError::Signer(c) | AccessError::Service(c) => PushError::Signer(c),
            other => PushError::Signer(format!("{other:?}")),
        }
    }
}

/// `PushEndpoint`: HTTPS, a host, no credentials, query or fragment, at most 512 bytes. Anything else is none.
pub fn endpoint(text: Option<&str>) -> Option<String> {
    let text = text?.trim();
    if text.is_empty() || text.len() > 512 {
        return None;
    }
    let rest = text.strip_prefix("https://").or_else(|| text.get(..8).filter(|p| p.eq_ignore_ascii_case("https://")).map(|_| &text[8..]))?;
    let authority = rest.split('/').next()?;
    if authority.is_empty() || authority.contains('@') || text.contains('?') || text.contains('#') || text.contains(char::is_whitespace) {
        return None;
    }
    let host = authority.rsplit_once(':').map_or(authority, |(h, port)| if port.bytes().all(|b| b.is_ascii_digit()) && !port.is_empty() { h } else { "" });
    if host.is_empty() || !host.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-') {
        return None;
    }
    Some(text.to_owned())
}

/// A message and the raw (r ‖ s) P-256 signature over exactly its bytes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Signed {
    pub message: Vec<u8>,
    pub signature: Vec<u8>,
}

fn encode(kind: &str, fields: &[&[u8]]) -> Vec<u8> {
    let label = label(kind);
    let mut all: Vec<&[u8]> = vec![label.as_bytes()];
    all.extend_from_slice(fields);
    length_prefixed::encode(&all)
}

fn fields(data: &[u8], kind: &str, count: usize) -> Result<Vec<Vec<u8>>, PushError> {
    if data.len() > 4096 {
        return Err(PushError::Malformed);
    }
    let f = length_prefixed::decode(data, count + 1).map_err(|_| PushError::Malformed)?;
    if f[0] != label(kind).as_bytes() {
        return Err(PushError::Malformed);
    }
    Ok(f[1..].to_vec())
}

fn ids(list: &[[u8; 32]]) -> Result<Vec<u8>, PushError> {
    let mut seen = std::collections::HashSet::new();
    if list.len() > MAX_DEVICES || !list.iter().all(|i| seen.insert(*i)) {
        return Err(PushError::Malformed);
    }
    Ok(list.concat())
}

fn sign(message: Vec<u8>, key: &[u8; 65], signer: &dyn Signer) -> Result<Signed, PushError> {
    if signer.public_key() != *key {
        return Err(PushError::WrongSigner);
    }
    let signature = signer.sign(&message)?.to_vec();
    Ok(Signed { message, signature })
}

fn nonce(given: Option<[u8; 16]>) -> [u8; 16] {
    given.unwrap_or_else(random_bytes::<16>)
}

// MARK: - This PC → relay: tell the phones

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum EventKind {
    Connected = 1,
    Registered = 2,
    ControllerConnected = 3,
    ControllerRegistered = 4,
}

/// `ScreenEvent.recipients`: every registration in use, never the actor, each once, at most 16, in the given order.
pub fn recipients(registered: &[[u8; 32]], actor: &[u8; 32]) -> Vec<[u8; 32]> {
    let mut seen = std::collections::HashSet::new();
    registered.iter().filter(|i| *i != actor && seen.insert(**i)).take(MAX_DEVICES).copied().collect()
}

/// `ScreenEvent`: this PC's name, what happened, when and which device — never screen content, codes or keys.
#[allow(clippy::too_many_arguments)]
pub fn event(mac_key: &[u8; 65], kind: EventKind, event_at: u64, mac_name: &str, actor_id: &[u8; 32], actor_name: &str, recipients: &[[u8; 32]], issued_at: u64, given_nonce: Option<[u8; 16]>) -> Result<Vec<u8>, PushError> {
    if !is_display_safe_name(mac_name, MAX_TEXT_BYTES) || !is_display_safe_name(actor_name, MAX_TEXT_BYTES) || recipients.contains(actor_id) {
        return Err(PushError::Malformed);
    }
    Ok(encode(
        "push notify",
        &[mac_key, &[kind as u8], &event_at.to_be_bytes(), mac_name.as_bytes(), actor_id, actor_name.as_bytes(), &ids(recipients)?, &issued_at.to_be_bytes(), &nonce(given_nonce)],
    ))
}

// MARK: - This PC → relay: poll

/// `MacFetch`: the devices registered and in use now, and the results of the commands handled since the last poll.
pub fn fetch(mac_key: &[u8; 65], device_ids: &[[u8; 32]], results: &[CommandResult], issued_at: u64, given_nonce: Option<[u8; 16]>) -> Result<Vec<u8>, PushError> {
    if results.len() > MAX_DEVICES {
        return Err(PushError::Malformed);
    }
    let carried: Vec<u8> = results.iter().flat_map(|r| r.encoded()).collect();
    Ok(encode("push fetch", &[mac_key, &ids(device_ids)?, &carried, &issued_at.to_be_bytes(), &nonce(given_nonce)]))
}

// MARK: - Phone → relay → this PC: remote stop

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    /// 「지금 끊기」.
    EndSession,
    /// 「이 기기 해지」 from the menu: whichever device is connected now.
    RevokeConnected,
    /// 「이 기기 해지」 from a notification: the device it named.
    RevokeDevice([u8; 32]),
    /// 「화면 제어 전체 끄기」.
    TurnOff,
}

impl Action {
    fn code(self) -> u8 {
        match self {
            Action::EndSession => 1,
            Action::RevokeConnected => 2,
            Action::RevokeDevice(_) => 3,
            Action::TurnOff => 4,
        }
    }
    fn target(self) -> Vec<u8> {
        if let Action::RevokeDevice(id) = self {
            id.to_vec()
        } else {
            Vec::new()
        }
    }
    fn parse(code: u8, target: &[u8]) -> Option<Self> {
        match (code, target.len()) {
            (1, 0) => Some(Action::EndSession),
            (2, 0) => Some(Action::RevokeConnected),
            (3, 32) => Some(Action::RevokeDevice(target.try_into().ok()?)),
            (4, 0) => Some(Action::TurnOff),
            _ => None,
        }
    }
    /// `RemoteStopAction.maxAge`.
    pub fn max_age_ms(self) -> u64 {
        match self {
            Action::EndSession | Action::RevokeConnected => 10 * 60 * 1000,
            Action::RevokeDevice(_) | Action::TurnOff => 7 * 24 * 60 * 60 * 1000,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Command {
    pub mac_fingerprint: [u8; 32],
    pub device_key: [u8; 65],
    pub action: Action,
    pub issued_at: u64,
    pub nonce: [u8; 16],
}

impl Command {
    pub fn encoded(&self) -> Vec<u8> {
        encode("remote command", &[&self.mac_fingerprint, &self.device_key, &[self.action.code()], &self.action.target(), &self.issued_at.to_be_bytes(), &self.nonce])
    }

    pub fn decode(data: &[u8]) -> Result<Self, PushError> {
        let f = fields(data, "remote command", 6)?;
        let action = (f[2].len() == 1).then(|| Action::parse(f[2][0], &f[3])).flatten().ok_or(PushError::Malformed)?;
        if f[1].len() != 65 || f[1][0] != 0x04 || crate::value::key(&crate::value::b64(&f[1])).is_err() {
            return Err(PushError::Malformed);
        }
        Ok(Command {
            mac_fingerprint: f[0].as_slice().try_into().map_err(|_| PushError::Malformed)?,
            device_key: f[1].as_slice().try_into().map_err(|_| PushError::Malformed)?,
            action,
            issued_at: u64::from_be_bytes(f[4].as_slice().try_into().map_err(|_| PushError::Malformed)?),
            nonce: f[5].as_slice().try_into().map_err(|_| PushError::Malformed)?,
        })
    }

    /// The sender: the fingerprint of its key, as in this PC's registry.
    pub fn device_id(&self) -> [u8; 32] {
        sha256(&self.device_key)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum Outcome {
    Applied = 1,
    NothingToDo = 2,
    Superseded = 3,
    Refused = 4,
}

/// This PC's signed answer to one command: command ID (32) ‖ outcome (1) ‖ signature (64).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandResult {
    pub command_id: [u8; 32],
    pub outcome: Outcome,
    pub signature: [u8; 64],
}

pub fn result_data(mac_fingerprint: &[u8; 32], command_id: &[u8; 32], outcome: Outcome) -> Vec<u8> {
    encode("remote command result", &[mac_fingerprint, command_id, &[outcome as u8]])
}

impl CommandResult {
    pub fn make(command_id: [u8; 32], outcome: Outcome, signer: &dyn Signer) -> Result<Self, PushError> {
        let signature = signer.sign(&result_data(&sha256(&signer.public_key()), &command_id, outcome))?;
        Ok(CommandResult { command_id, outcome, signature })
    }
    pub fn encoded(&self) -> Vec<u8> {
        [self.command_id.as_slice(), &[self.outcome as u8], &self.signature].concat()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommandError {
    Malformed,
    OtherMac,
    UnknownDevice,
    BadSignature,
    Expired,
    Replayed,
    ReplayCapacityExceeded,
}

/// `RemoteCommandVerifier`: only a device in this PC's own registry, unexpired, can command it; each command once.
pub struct Verifier {
    mac_fingerprint: [u8; 32],
    capacity: usize,
    seen: Mutex<(HashMap<Vec<u8>, u64>, VecDeque<Vec<u8>>)>,
}

impl Verifier {
    pub fn new(mac_fingerprint: [u8; 32]) -> Self {
        Verifier { mac_fingerprint, capacity: 4096, seen: Mutex::new((HashMap::new(), VecDeque::new())) }
    }

    /// `key` is the registry's lookup: none for unknown and expired devices.
    pub fn verify(&self, signed: &Signed, key: &dyn Fn(&[u8; 32]) -> Option<[u8; 65]>, now_ms: u64) -> Result<Command, CommandError> {
        let command = Command::decode(&signed.message).map_err(|_| CommandError::Malformed)?;
        if command.mac_fingerprint != self.mac_fingerprint {
            return Err(CommandError::OtherMac);
        }
        let registered = key(&command.device_id()).filter(|k| *k == command.device_key).ok_or(CommandError::UnknownDevice)?;
        let verifying = crate::value::key(&crate::value::b64(&registered)).map_err(|_| CommandError::Malformed)?;
        if !verify(&verifying, &signed.message, &signed.signature) {
            return Err(CommandError::BadSignature);
        }
        if command.issued_at > now_ms.saturating_add(SKEW_MS) || now_ms.saturating_sub(command.issued_at) > command.action.max_age_ms() {
            return Err(CommandError::Expired);
        }
        let seen_key = [command.device_id().as_slice(), &command.nonce].concat();
        let mut seen = self.seen.lock().unwrap_or_else(|e| e.into_inner());
        let (until, order) = &mut *seen;
        until.retain(|_, u| *u >= now_ms);
        order.retain(|k| until.contains_key(k));
        if until.contains_key(&seen_key) {
            return Err(CommandError::Replayed);
        }
        if order.len() >= self.capacity {
            return Err(CommandError::ReplayCapacityExceeded);
        }
        until.insert(seen_key.clone(), command.issued_at + command.action.max_age_ms() + SKEW_MS);
        order.push_back(seen_key);
        Ok(command)
    }
}

/// What a remote command may still reach (`RemoteStopState`).
#[derive(Debug, Clone, Default)]
pub struct State {
    /// When sharing was turned on here; none while off.
    pub on_since: Option<u64>,
    /// The device ID of the session now and when it began.
    pub session: Option<([u8; 32], u64)>,
    /// Each registration's latest approval here; the open Cloudflare connection's IDs with its start.
    pub registered_at: HashMap<[u8; 32], u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Effect {
    EndSession,
    Revoke([u8; 32]),
    TurnOff,
}

/// `RemoteStopDecision.decide`: a command never undoes what happened here after it was sent.
pub fn decide(command: &Command, state: &State) -> (Option<Effect>, Outcome) {
    let latest = command.issued_at.saturating_add(SKEW_MS);
    match command.action {
        Action::EndSession | Action::RevokeConnected => match state.session {
            None => (None, Outcome::NothingToDo),
            Some((_, since)) if since > latest => (None, Outcome::Superseded),
            Some((id, _)) => (Some(if command.action == Action::EndSession { Effect::EndSession } else { Effect::Revoke(id) }), Outcome::Applied),
        },
        Action::RevokeDevice(target) => match state.registered_at.get(&target) {
            None => (None, Outcome::NothingToDo),
            Some(at) if *at > latest => (None, Outcome::Superseded),
            Some(_) => (Some(Effect::Revoke(target)), Outcome::Applied),
        },
        Action::TurnOff => match state.on_since {
            None => (None, Outcome::NothingToDo),
            Some(on) if on > latest => (None, Outcome::Superseded),
            Some(_) => (Some(Effect::TurnOff), Outcome::Applied),
        },
    }
}

// MARK: - Liveness

/// `PushLiveness`: whether the rounds reach the relay for some phone (30 minutes, the push gate) and whether one of
/// them would hear this PC's notifications (90 seconds, the QR phone watch). A round with no phone closes both.
#[derive(Default)]
pub struct Liveness {
    last: Mutex<(Option<u64>, Option<u64>)>,
}

impl Liveness {
    pub fn note_round(&self, phones: usize, watching: usize, now_ms: u64) {
        let date = (phones > 0).then_some(now_ms);
        let watched = if phones > 0 && watching > 0 { date } else { None };
        *self.last.lock().unwrap_or_else(|e| e.into_inner()) = (date, watched);
    }
    fn fresh(last: Option<u64>, now_ms: u64, window: u64) -> bool {
        last.is_some_and(|t| now_ms >= t && now_ms - t < window)
    }
    pub fn is_live(&self, now_ms: u64) -> bool {
        Self::fresh(self.last.lock().unwrap_or_else(|e| e.into_inner()).0, now_ms, GATE_WINDOW_MS)
    }
    pub fn is_watching(&self, now_ms: u64) -> bool {
        Self::fresh(self.last.lock().unwrap_or_else(|e| e.into_inner()).1, now_ms, WATCH_WINDOW_MS)
    }
}

// MARK: - The relay over HTTPS

pub trait Transport: Send + Sync {
    /// One POST of a JSON body; the status and the body.
    fn post(&self, body: &[u8]) -> Result<(u16, Vec<u8>), PushError>;
}

/// HTTPS with no redirects, no cookies and a 15-second limit (`URLSessionPushTransport`).
pub struct Https {
    pub url: String,
}

impl Transport for Https {
    fn post(&self, body: &[u8]) -> Result<(u16, Vec<u8>), PushError> {
        let agent: ureq::Agent = ureq::Agent::config_builder().max_redirects(0).http_status_as_error(false).timeout_global(Some(Duration::from_secs(15))).build().into();
        let mut response = agent.post(&self.url).header("content-type", "application/json").send(body).map_err(|_| PushError::Unavailable)?;
        let status = response.status().as_u16();
        let bytes = response.body_mut().with_config().limit(256 * 1024).read_to_vec().map_err(|_| PushError::MalformedResponse)?;
        Ok((status, bytes))
    }
}

/// What one poll answered (`PushFetchReply`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reply {
    pub commands: Vec<Signed>,
    /// How many named devices hold a token for this PC; none from a relay that does not say, or a number out of range.
    pub watching: Option<usize>,
}

pub struct Client {
    pub transport: Box<dyn Transport>,
}

impl Client {
    fn post(&self, kind: &str, signed: &Signed) -> Result<Vec<u8>, PushError> {
        // Sorted keys and standard base64, as `JSONSerialization` with `.sortedKeys` and `base64EncodedString()`.
        let body = serde_json::to_vec(&json!({ "message": STANDARD.encode(&signed.message), "signature": STANDARD.encode(&signed.signature), "type": kind })).expect("JSON serializes");
        let (status, data) = self.transport.post(&body)?;
        if !(200..300).contains(&status) {
            let code = serde_json::from_slice::<Value>(&data).ok().and_then(|v| v["error"].as_str().map(|s| s.chars().take(64).collect())).unwrap_or(format!("http_{status}"));
            return Err(PushError::Rejected(status, code));
        }
        Ok(data)
    }

    pub fn notify(&self, signed: &Signed) -> Result<(), PushError> {
        self.post("notify", signed).map(|_| ())
    }

    pub fn fetch(&self, signed: &Signed) -> Result<Reply, PushError> {
        let data = self.post("fetch", signed)?;
        let body: Value = serde_json::from_slice(&data).map_err(|_| PushError::MalformedResponse)?;
        let commands = body["commands"].as_array().ok_or(PushError::MalformedResponse)?;
        let commands = commands
            .iter()
            .take(MAX_DEVICES)
            .map(|c| {
                let message = STANDARD.decode(c["message"].as_str()?).ok().filter(|m| m.len() <= 4096)?;
                let signature = STANDARD.decode(c["signature"].as_str()?).ok()?;
                Some(Signed { message, signature })
            })
            .collect::<Option<Vec<_>>>()
            .ok_or(PushError::MalformedResponse)?;
        // Read on its own: a count this PC cannot use opens nothing and costs no command.
        let watching = body.get("watching").and_then(Value::as_u64).filter(|n| *n <= MAX_DEVICES as u64).map(|n| n as usize);
        Ok(Reply { commands, watching })
    }
}

/// What one poll did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Round {
    pub added: usize,
    pub watching: Option<usize>,
}

/// `RemoteStopPoller`: poll, check each command, act once, answer with a signed result on the next poll.
pub struct Poller {
    pub client: Client,
    pub verifier: Verifier,
    waiting: Mutex<(Vec<CommandResult>, HashMap<[u8; 32], Outcome>, VecDeque<[u8; 32]>)>,
}

const REMEMBERED: usize = 256;

impl Poller {
    pub fn new(client: Client, mac_fingerprint: [u8; 32]) -> Self {
        Poller { client, verifier: Verifier::new(mac_fingerprint), waiting: Mutex::new((Vec::new(), HashMap::new(), VecDeque::new())) }
    }

    pub fn has_undelivered(&self) -> bool {
        !self.waiting.lock().unwrap_or_else(|e| e.into_inner()).0.is_empty()
    }

    /// One round. `apply` runs only for a verified command, once; a command answered before gets the same answer.
    pub fn poll(&self, signer: &dyn Signer, device_ids: &[[u8; 32]], key: &dyn Fn(&[u8; 32]) -> Option<[u8; 65]>, apply: &mut dyn FnMut(&Command) -> Outcome, now_ms: u64) -> Result<Round, PushError> {
        let carried = self.waiting.lock().unwrap_or_else(|e| e.into_inner()).0.clone();
        let mac_key = signer.public_key();
        let reply = self.client.fetch(&sign(fetch(&mac_key, device_ids, &carried, now_ms, None)?, &mac_key, signer)?)?;
        self.waiting.lock().unwrap_or_else(|e| e.into_inner()).0.retain(|r| !carried.contains(r));
        let mut added = 0;
        for signed in &reply.commands {
            let id = sha256(&signed.message);
            if self.waiting.lock().unwrap_or_else(|e| e.into_inner()).0.iter().any(|r| r.command_id == id) {
                continue;
            }
            let earlier = self.waiting.lock().unwrap_or_else(|e| e.into_inner()).1.get(&id).copied();
            let outcome = match earlier {
                Some(o) => Some(o),
                None => match self.verifier.verify(signed, key, now_ms) {
                    Ok(command) => {
                        let o = apply(&command);
                        let mut w = self.waiting.lock().unwrap_or_else(|e| e.into_inner());
                        w.1.insert(id, o);
                        w.2.push_back(id);
                        while w.2.len() > REMEMBERED {
                            if let Some(old) = w.2.pop_front() {
                                w.1.remove(&old);
                            }
                        }
                        Some(o)
                    }
                    Err(CommandError::Expired) | Err(CommandError::UnknownDevice) => Some(Outcome::Refused),
                    Err(_) => None,
                },
            };
            let Some(outcome) = outcome else { continue };
            let result = CommandResult::make(id, outcome, signer)?;
            let mut w = self.waiting.lock().unwrap_or_else(|e| e.into_inner());
            w.0.push(result);
            while w.0.len() > MAX_DEVICES {
                w.0.remove(0);
            }
            added += 1;
        }
        Ok(Round { added, watching: reply.watching.map(|n| n.min(device_ids.len())) })
    }

    /// Delivers waiting results without taking new commands (once more after a remote 「끄기」).
    pub fn deliver(&self, signer: &dyn Signer, device_ids: &[[u8; 32]], now_ms: u64) -> Result<(), PushError> {
        let carried = self.waiting.lock().unwrap_or_else(|e| e.into_inner()).0.clone();
        if carried.is_empty() {
            return Ok(());
        }
        let mac_key = signer.public_key();
        self.client.fetch(&sign(fetch(&mac_key, device_ids, &carried, now_ms, None)?, &mac_key, signer)?)?;
        self.waiting.lock().unwrap_or_else(|e| e.into_inner()).0.retain(|r| !carried.contains(r));
        Ok(())
    }
}

/// Signs a notification with this PC's host key and sends it once; an unknown delivery is never replayed.
pub fn notify(client: &Client, signer: &dyn Signer, message: Vec<u8>) -> Result<(), PushError> {
    let key = signer.public_key();
    client.notify(&sign(message, &key, signer)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoints_follow_push_endpoint() {
        let url = "https://relay-fixture.supabase.co/functions/v1/screen-push";
        assert_eq!(endpoint(Some(url)).as_deref(), Some(url));
        assert_eq!(endpoint(Some(" https://h.example:8443/x ")).as_deref(), Some("https://h.example:8443/x"));
        for bad in ["", "http://h/x", "https://u:p@h/x", "https://h/x?q", "https://h/x#f", "https:///x", "https://h x/"] {
            assert_eq!(endpoint(Some(bad)), None, "{bad}");
        }
        assert_eq!(endpoint(None), None);
    }

    #[test]
    fn liveness_opens_the_watch_only_with_a_watching_phone_and_for_ninety_seconds() {
        let l = Liveness::default();
        assert!(!l.is_live(0) && !l.is_watching(0), "closed before the first round");
        l.note_round(1, 0, 1_000);
        assert!(l.is_live(1_000) && !l.is_watching(1_000), "a QR phone without 「알림 받기」 does not watch");
        l.note_round(2, 1, 2_000);
        assert!(l.is_watching(2_000 + WATCH_WINDOW_MS - 1));
        assert!(!l.is_watching(2_000 + WATCH_WINDOW_MS), "90 seconds after the last watched round it closes");
        assert!(l.is_live(2_000 + GATE_WINDOW_MS - 1) && !l.is_live(2_000 + GATE_WINDOW_MS));
        assert!(!l.is_watching(1_999), "a clock that went back is not fresh");
        l.note_round(0, 0, 3_000);
        assert!(!l.is_live(3_000) && !l.is_watching(3_000), "a round with no phone closes both at once");
    }
}
