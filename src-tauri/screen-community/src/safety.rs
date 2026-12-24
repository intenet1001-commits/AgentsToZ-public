//! Common Screen safety wire v1, receiver side (docs/design/community-screen-safety-2026-11-03.md;
//! `CommunityScreenSafety.swift`, `ScreenCommunityBroker.safetyPoll`).
//!
//! A receiving desktop opens no connection until a verified `safety-round` for its current activation lists at least
//! one watcher. An empty list is `SAFETY_NO_WATCHER`: genuine, current, and still closed. There is no exception.

use p256::ecdsa::signature::Verifier;
use p256::ecdsa::Signature;
use serde_json::{json, Value};

use crate::access::{authorization_digest, AccessError, AccessRequest, Authority, Authorization, DeviceKind, Envelope, Reply, Signer, UseSession, REQUEST_DOMAIN};
use crate::value::{b64, id, integer, is_id, key, key_text, object, unb64};

pub const RESULT_DOMAIN: &[u8] = b"agentstoz.community-screen-safety.result/v1\0";
pub const WATCHERS_DOMAIN: &[u8] = b"agentstoz.community-screen-safety.watchers/v1\0";
/// Seconds between polls (`ScreenCommunitySafetyPoller`).
pub const POLL_INTERVAL_SECS: u64 = 30;
/// A successful round never keeps a witness longer than this after its own dispatch.
pub const WITNESS_MAX_SECS: u64 = 1_800;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Power {
    On,
    Waiting,
    Off,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostSession {
    pub channel_id: String,
    pub controller_enrollment_id: String,
    pub since: u64,
}

/// The exact native receiving state the poll reports (`CommunitySafetyHostState`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostState {
    pub power: Power,
    pub held: bool,
    pub session: Option<HostSession>,
    pub observation_sequence: u64,
}

impl HostState {
    pub fn value(&self) -> Value {
        let power = match self.power {
            Power::On => "on",
            Power::Waiting => "waiting",
            Power::Off => "off",
        };
        let session = self.session.as_ref().map(|s| json!({"channelId": s.channel_id, "controllerEnrollmentId": s.controller_enrollment_id, "since": s.since}));
        json!({"power": power, "held": self.held, "observationSequence": self.observation_sequence, "session": session})
    }
}

/// `receiver-safety-poll` `[communityId, activationId, afterSequence, results, state, true]` — the sixth argument opts
/// in to member watchers (non-admin rows with `administrator:false`), as the Mac sends it.
pub fn poll_request(own: &Authorization, activation_id: &str, after_sequence: u64, results: Vec<Value>, state: &HostState, now_ms: u64) -> Result<AccessRequest, AccessError> {
    if !is_id(activation_id) || results.len() > 16 || state.observation_sequence == 0 {
        return Err(AccessError::Malformed);
    }
    if let Some(s) = &state.session {
        if !is_id(&s.channel_id) || !is_id(&s.controller_enrollment_id) {
            return Err(AccessError::Malformed);
        }
    }
    AccessRequest::new(
        "receiver-safety-poll",
        Some(&own.enrollment_id),
        vec![json!(own.community_id), json!(activation_id), json!(after_sequence), Value::Array(results), state.value(), json!(true)],
        now_ms,
    )
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Watcher {
    pub enrollment_id: String,
    pub device_id: String,
    pub host_public_key: String,
    pub operation_public_key: String,
    pub key_epoch: u64,
    pub revision: u64,
    pub policy_digest: String,
    pub subscription_generation: String,
    pub authorization_expires_at: u64,
    pub administrator: bool,
}

fn is_digest(v: &str) -> bool {
    v.len() == 64 && v.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// SHA-256 hex of the watchers domain ‖ JSON `[1, communityId, receiverEnrollmentId, activationId, receiverPolicyDigest, rows]`.
pub fn watcher_hash(community_id: &str, receiver_enrollment_id: &str, activation_id: &str, receiver_policy_digest: &str, watchers: &[Watcher]) -> String {
    let rows: Vec<Value> = watchers
        .iter()
        .map(|w| {
            json!([w.enrollment_id, w.device_id, w.host_public_key, w.operation_public_key, w.key_epoch, w.revision, w.policy_digest, w.subscription_generation, w.administrator])
        })
        .collect();
    let body = serde_json::to_vec(&json!([1, community_id, receiver_enrollment_id, activation_id, receiver_policy_digest, rows])).expect("JSON serializes");
    crate::access::hex(&crate::sha256(&[WATCHERS_DOMAIN, &body].concat()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    End,
    TurnOff,
    Revoke,
}

impl Action {
    pub fn lifetime_ms(self) -> u64 {
        if self == Action::End {
            600_000
        } else {
            604_800_000
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Ended,
    TurnedOff,
    Revoked,
    NothingToDo,
    Refused,
    Superseded,
}

impl Outcome {
    pub fn text(self) -> &'static str {
        match self {
            Outcome::Ended => "ended",
            Outcome::TurnedOff => "turned-off",
            Outcome::Revoked => "revoked",
            Outcome::NothingToDo => "nothing-to-do",
            Outcome::Refused => "refused",
            Outcome::Superseded => "superseded",
        }
    }
}

/// A watcher's remote stop, verified against its original RAM-key signature and the round's watcher rows.
#[derive(Debug, Clone)]
pub struct Command {
    pub command_id: String,
    pub sequence: u64,
    pub accepted_at: u64,
    pub expires_at: u64,
    pub receiver_policy_digest: String,
    pub subscription_generation: String,
    pub authorization: Authorization,
    pub use_session: UseSession,
    pub action: Action,
    pub target_enrollment_id: Option<String>,
    pub expected_session_id: Option<String>,
}

fn envelope_value(v: &Value) -> Result<Envelope, AccessError> {
    Envelope::from_value(v)
}

fn nullable_id(v: &Value) -> Result<Option<String>, AccessError> {
    if v.is_null() {
        Ok(None)
    } else {
        id(v).map(Some)
    }
}

impl Command {
    fn verify(value: &Value, authority: &Authority, receiver: &Authorization, activation_id: &str, watchers: &[Watcher], now_ms: u64) -> Result<Self, AccessError> {
        let o = object(value, &["commandId", "sequence", "acceptedAt", "expiresAt", "receiverPolicyDigest", "subscriptionGeneration", "authorization", "useSession", "request"])?;
        let command_id = id(&o["commandId"])?;
        let sequence = integer(&o["sequence"])?;
        let at = integer(&o["acceptedAt"])?;
        let expiry = integer(&o["expiresAt"])?;
        let auth = Reply::verify(&envelope_value(&o["authorization"])?, authority, None, at)?.authorization(authority, at)?;
        let use_session = Reply::verify(&envelope_value(&o["useSession"])?, authority, None, at)?.session(&auth, at)?;
        let request = envelope_value(&o["request"])?;
        let bytes = unb64(&request.payload, 32_000)?;
        let f: Value = serde_json::from_slice(&bytes).map_err(|_| AccessError::Malformed)?;
        let f = f.as_array().filter(|f| f.len() == 7).ok_or(AccessError::WrongCommunity)?;
        let args = f[6].as_array().filter(|a| a.len() == 5).ok_or(AccessError::WrongCommunity)?;
        let receiver_digest = authorization_digest(receiver);
        let watcher = watchers.iter().find(|w| w.enrollment_id == auth.enrollment_id).ok_or(AccessError::WrongCommunity)?;
        if integer(&f[0]).ok() != Some(2)
            || f[1] != "screen-safety-stop"
            || f[2].as_str() != Some(command_id.as_str())
            || f[5].as_str() != Some(auth.enrollment_id.as_str())
            || args[0].as_str() != Some(receiver.community_id.as_str())
            || args[1].as_str() != Some(use_session.session_id.as_str())
            || args[2].as_str() != Some(receiver.enrollment_id.as_str())
            || args[3].as_str() != Some(activation_id)
            || auth.community_id != receiver.community_id
            || auth.device_kind != DeviceKind::Mobile
            || !use_session.has("screen.view")
            || sequence == 0
            || o["receiverPolicyDigest"].as_str() != Some(receiver_digest.as_str())
            || watcher.device_id != auth.device_id
            || watcher.host_public_key != auth.host_public_key
            || watcher.operation_public_key != auth.public_key
            || watcher.key_epoch != auth.key_epoch
            || watcher.revision != auth.revision
            || watcher.policy_digest != authorization_digest(&auth)
            || o["subscriptionGeneration"].as_str() != Some(watcher.subscription_generation.as_str())
        {
            return Err(AccessError::WrongCommunity);
        }
        let original_at = integer(&f[3])?;
        let nonce_ok = f[4].as_str().and_then(|n| unb64(n, 43).ok()).is_some_and(|n| n.len() == 32);
        if !nonce_ok || original_at > at + 5_000 || at > original_at + 60_000 || at > now_ms + 5_000 {
            return Err(AccessError::Expired);
        }
        let c = object(&args[4], &["action", "targetEnrollmentId", "expectedSessionId"])?;
        let target = nullable_id(&c["targetEnrollmentId"])?;
        let expected = nullable_id(&c["expectedSessionId"])?;
        let action = match (c["action"].as_str(), &target, &expected) {
            (Some("end"), None, Some(_)) => Action::End,
            (Some("turnOff"), None, None) => Action::TurnOff,
            (Some("revoke"), Some(_), None) => Action::Revoke,
            _ => return Err(AccessError::Malformed),
        };
        if !watcher.administrator && action != Action::End {
            return Err(AccessError::WrongCommunity);
        }
        if expiry <= now_ms || expiry > original_at + action.lifetime_ms() || expiry <= at {
            return Err(AccessError::Expired);
        }
        let signature = Signature::from_slice(&unb64(&request.signature, 86)?).map_err(|_| AccessError::InvalidSignature)?;
        if key(&use_session.public_key)?.verify(&[REQUEST_DOMAIN, &bytes].concat(), &signature).is_err() {
            return Err(AccessError::InvalidSignature);
        }
        Ok(Command {
            command_id,
            sequence,
            accepted_at: at,
            expires_at: expiry,
            receiver_policy_digest: receiver_digest,
            subscription_generation: watcher.subscription_generation.clone(),
            authorization: auth,
            use_session,
            action,
            target_enrollment_id: target,
            expected_session_id: expected,
        })
    }
}

#[derive(Debug, Clone)]
pub struct Round {
    pub receiver: Authorization,
    pub activation_id: String,
    pub poll_request_id: String,
    pub watchers: Vec<Watcher>,
    pub commands: Vec<Command>,
    pub watcher_set_hash: String,
    pub community_revision: u64,
    pub next_sequence: u64,
    pub issued_at: u64,
    pub expires_at: u64,
}

impl Round {
    /// `CommunitySafetyRound.verify`. `acknowledgement_only` (a result flush after turning off) accepts an empty
    /// watcher list and skips commands; every other caller gets `SAFETY_NO_WATCHER` for an empty one.
    pub fn verify(
        envelope: &Envelope,
        authority: &Authority,
        own: &Authorization,
        activation_id: &str,
        request: &AccessRequest,
        now_ms: u64,
        acknowledgement_only: bool,
    ) -> Result<Self, AccessError> {
        let reply = Reply::verify(envelope, authority, Some(&request.id), now_ms)?;
        if reply.kind != "safety-round" {
            return Err(AccessError::WrongRequest);
        }
        let o = object(&reply.value, &[
            "version", "receiver", "activationId", "pollRequestId", "pollNonce", "communityRevision", "watcherSetHash", "watchers", "commands",
            "nextSequence", "issuedAt", "expiresAt",
        ])?;
        let as_authorization = Reply { kind: "authorization".into(), value: o["receiver"].clone(), ..reply.clone() };
        let receiver = as_authorization.authorization(authority, now_ms)?;
        let at = integer(&o["issuedAt"])?;
        let expiry = integer(&o["expiresAt"])?;
        let revision = integer(&o["communityRevision"])?;
        let next = integer(&o["nextSequence"])?;
        let rows = o["watchers"].as_array().ok_or(AccessError::Malformed)?;
        let records = o["commands"].as_array().ok_or(AccessError::Malformed)?;
        if integer(&o["version"])? != 1
            || o["activationId"].as_str() != Some(activation_id)
            || o["pollRequestId"].as_str() != Some(request.id.as_str())
            || o["pollNonce"].as_str() != Some(request.nonce.as_str())
            || receiver.device_kind != DeviceKind::Desktop
            || !receiver.has("screen.receive.view")
            || authorization_digest(&receiver) != authorization_digest(own)
            || at != reply.issued_at
            || at > now_ms + 5_000
            || expiry <= now_ms
            || expiry > receiver.expires_at.min(at + 90_000)
            || revision < receiver.revision
            || rows.len() > 16
            || records.len() > 4
        {
            return Err(AccessError::Expired);
        }
        if !acknowledgement_only && rows.is_empty() {
            return Err(AccessError::Service("SAFETY_NO_WATCHER".into()));
        }
        let mut watchers = Vec::with_capacity(rows.len());
        for row in rows {
            let r = object(row, &[
                "enrollmentId", "deviceId", "hostPublicKey", "operationPublicKey", "keyEpoch", "revision", "policyDigest", "subscriptionGeneration",
                "authorizationExpiresAt", "administrator",
            ])?;
            let w = Watcher {
                enrollment_id: id(&r["enrollmentId"])?,
                device_id: id(&r["deviceId"])?,
                host_public_key: key_text(&r["hostPublicKey"])?,
                operation_public_key: key_text(&r["operationPublicKey"])?,
                key_epoch: integer(&r["keyEpoch"])?,
                revision: integer(&r["revision"])?,
                policy_digest: r["policyDigest"].as_str().ok_or(AccessError::Malformed)?.to_owned(),
                subscription_generation: id(&r["subscriptionGeneration"])?,
                authorization_expires_at: integer(&r["authorizationExpiresAt"])?,
                administrator: r["administrator"].as_bool().ok_or(AccessError::Malformed)?,
            };
            if w.key_epoch == 0
                || w.revision == 0
                || w.revision > revision
                || w.host_public_key == w.operation_public_key
                || !is_digest(&w.policy_digest)
                || w.authorization_expires_at < expiry
                || w.authorization_expires_at > at + 90_000
            {
                return Err(AccessError::WrongCommunity);
            }
            watchers.push(w);
        }
        let sorted = watchers.windows(2).all(|p| p[0].enrollment_id < p[1].enrollment_id);
        let mut devices: Vec<&str> = watchers.iter().map(|w| w.device_id.as_str()).collect();
        devices.sort_unstable();
        devices.dedup();
        if !sorted || devices.len() != watchers.len() {
            return Err(AccessError::Malformed);
        }
        let hash = watcher_hash(&own.community_id, &own.enrollment_id, activation_id, &authorization_digest(&receiver), &watchers);
        if o["watcherSetHash"].as_str() != Some(hash.as_str()) {
            return Err(AccessError::InvalidSignature);
        }
        let commands = if acknowledgement_only {
            Vec::new()
        } else {
            records.iter().map(|r| Command::verify(r, authority, &receiver, activation_id, &watchers, now_ms)).collect::<Result<Vec<_>, _>>()?
        };
        let mut ids: Vec<&str> = commands.iter().map(|c| c.command_id.as_str()).collect();
        ids.sort_unstable();
        ids.dedup();
        let mut sequences: Vec<u64> = commands.iter().map(|c| c.sequence).collect();
        sequences.sort_unstable();
        sequences.dedup();
        if ids.len() != commands.len() || sequences.len() != commands.len() || commands.last().is_some_and(|c| c.sequence != next) {
            return Err(AccessError::Malformed);
        }
        Ok(Round {
            receiver,
            activation_id: activation_id.into(),
            poll_request_id: request.id.clone(),
            watchers,
            commands,
            watcher_set_hash: hash,
            community_revision: revision,
            next_sequence: next,
            issued_at: at,
            expires_at: expiry,
        })
    }
}

/// The host-key-signed result of one command: payload = JSON `[1, communityId, receiverEnrollmentId, activationId,
/// commandId, outcome, issuedAt]`, signature over the result domain ‖ payload (`CommunitySafetyHostResult.make`).
pub fn host_result(own: &Authorization, activation_id: &str, command_id: &str, outcome: Outcome, signer: &dyn Signer, now_ms: u64) -> Result<Envelope, AccessError> {
    if ![own.community_id.as_str(), &own.enrollment_id, activation_id, command_id].iter().all(|v| is_id(v)) || b64(&signer.public_key()) != own.host_public_key {
        return Err(AccessError::Malformed);
    }
    let bytes = serde_json::to_vec(&json!([1, own.community_id, own.enrollment_id, activation_id, command_id, outcome.text(), now_ms])).expect("JSON serializes");
    let signature = signer.sign(&[RESULT_DOMAIN, &bytes].concat())?;
    Ok(Envelope { payload: b64(&bytes), signature: b64(&signature) })
}

/// The command id a stored result answers (field 4 of its payload).
pub fn result_command_id(result: &Envelope) -> Option<String> {
    let bytes = unb64(&result.payload, 4096).ok()?;
    let fields: Value = serde_json::from_slice(&bytes).ok()?;
    fields.as_array().filter(|f| f.len() == 7)?.get(4)?.as_str().map(str::to_owned)
}

/// Verifies a stored host result with the host's public key (the mobile's check, used here in tests and on reload).
pub fn verify_host_result(result: &Envelope, host_key: &str) -> bool {
    let (Ok(bytes), Ok(sig)) = (unb64(&result.payload, 4096), unb64(&result.signature, 86)) else { return false };
    let Ok(k) = key(host_key) else { return false };
    crate::access::verify(&k, &[RESULT_DOMAIN, &bytes].concat(), &sig)
}
