//! Community access v2: signed requests to `POST {origin}/v2` and issuer-signed replies
//! (`CommunityAccessRequest`, `CommunityAccessReply`, `CommunityRelayTicket` in ScreenControlCore;
//! `readAccessRequest`, `accessSigned`, the `relay-ticket` branch of accessRegistry.ts).
//!
//! A desktop Viewer uses three calls, each signed by its operation key with its enrollment as actor:
//! `authorization` [communityId], `directory` [communityId, null] and
//! `relay-ticket` [communityId, "screen", connectionId, "client", null].

use p256::ecdsa::signature::Verifier;
use p256::ecdsa::{Signature, VerifyingKey};
use serde_json::{json, Map, Value};

use crate::value::{b64, id, integer, is_id, is_name, key, key_text, object, random_bytes, unb64};

pub const REQUEST_DOMAIN: &[u8] = b"agentstoz.community-access.request/v2\0";
pub const RESPONSE_DOMAIN: &[u8] = b"agentstoz.community-access.response/v2\0";
pub const MACOS_OWNER_PRESENCE_POLICY: &str = "macos-owner-presence-v1";
/// Credential lifetime the issuer grants (`ACCESS_LEASE_MS`).
pub const LEASE_MS: u64 = 90_000;
const SKEW_MS: u64 = 60_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AccessError {
    Malformed,
    InvalidSignature,
    Expired,
    WrongRequest,
    WrongCommunity,
    /// The issuer's own refusal code, e.g. `NOT_AUTHORIZED`.
    Service(String),
    /// The key broker could not sign (cancelled consent, missing TPM key...).
    Signer(String),
}

/// A P-256 key that signs SHA-256 ECDSA and returns raw r‖s (CryptoKit `rawRepresentation`, Node `ieee-p1363`).
/// The Windows implementation keeps the private key in the TPM; it never crosses into JS.
pub trait Signer {
    /// X9.63 uncompressed public key.
    fn public_key(&self) -> [u8; 65];
    fn sign(&self, message: &[u8]) -> Result<[u8; 64], AccessError>;
}

pub fn verify(key: &VerifyingKey, message: &[u8], signature: &[u8]) -> bool {
    signature.len() == 64 && Signature::from_slice(signature).map(|s| key.verify(message, &s).is_ok()).unwrap_or(false)
}

/// Trust is fixed at build time, like the Mac's sealed `ScreenCommunityDeployment`. Never taken from `/health`.
#[derive(Clone, Debug)]
pub struct Authority {
    pub origin: String,
    pub issuer: VerifyingKey,
    pub profile_id: String,
}

impl Authority {
    pub fn new(origin: &str, issuer: &str, profile_id: &str) -> Result<Self, AccessError> {
        let origin = origin.strip_suffix('/').unwrap_or(origin);
        let host = origin.strip_prefix("https://").ok_or(AccessError::Malformed)?;
        if host.is_empty() || host.contains(['/', ':', '?', '#', '@']) || !host.ends_with(".workers.dev") || !is_id(profile_id) {
            return Err(AccessError::Malformed);
        }
        Ok(Authority { origin: origin.to_owned(), issuer: key(issuer)?, profile_id: profile_id.to_owned() })
    }
    pub fn access_url(&self) -> String {
        format!("{}/v2", self.origin)
    }
    pub fn relay_url(&self) -> String {
        format!("wss://{}/relay", &self.origin["https://".len()..])
    }
}

/// `{payload, signature}`, both base64url.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Envelope {
    pub payload: String,
    pub signature: String,
}

impl Envelope {
    pub fn to_value(&self) -> Value {
        json!({"payload": self.payload, "signature": self.signature})
    }
    pub fn to_json(&self) -> Vec<u8> {
        serde_json::to_vec(&self.to_value()).expect("strings serialize")
    }
    /// Exactly `payload` and `signature`; an access reply never carries a host signature.
    pub fn from_value(value: &Value) -> Result<Self, AccessError> {
        let map = object(value, &["payload", "signature"])?;
        match (map["payload"].as_str(), map["signature"].as_str()) {
            (Some(p), Some(s)) => Ok(Envelope { payload: p.to_owned(), signature: s.to_owned() }),
            _ => Err(AccessError::Malformed),
        }
    }
    pub fn from_json(bytes: &[u8]) -> Result<Self, AccessError> {
        Self::from_value(&serde_json::from_slice(bytes).map_err(|_| AccessError::Malformed)?)
    }
}

pub struct AccessRequest {
    pub id: String,
    pub nonce: String,
    pub bytes: Vec<u8>,
}

impl AccessRequest {
    /// `[2, op, id, at, nonce, actor, args]`. `id` and `nonce` are fresh unless a test fixes them.
    pub fn new(op: &str, actor: Option<&str>, args: Vec<Value>, now_ms: u64) -> Result<Self, AccessError> {
        Self::with(op, actor, args, now_ms, crate::value::new_id(), random_bytes::<32>())
    }
    pub fn with(op: &str, actor: Option<&str>, args: Vec<Value>, now_ms: u64, id: String, nonce: [u8; 32]) -> Result<Self, AccessError> {
        // The Worker's readAccessRequest and Swift CommunityAccessRequest allow six for these two (2026-11-09).
        let limit = if op == "approve-management" || op == "receiver-safety-poll" { 6 } else { 5 };
        if args.len() > limit || !is_id(&id) || actor.is_some_and(|a| !is_id(a)) || now_ms > 9_007_199_254_740_991 {
            return Err(AccessError::Malformed);
        }
        let nonce = b64(&nonce);
        let bytes = serde_json::to_vec(&json!([2, op, id, now_ms, nonce, actor, args])).expect("JSON values serialize");
        if bytes.len() > 24_000 {
            return Err(AccessError::Malformed);
        }
        Ok(AccessRequest { id, nonce, bytes })
    }
    pub fn signed(&self, signer: &dyn Signer) -> Result<Envelope, AccessError> {
        let signature = signer.sign(&[REQUEST_DOMAIN, &self.bytes].concat())?;
        Ok(Envelope { payload: b64(&self.bytes), signature: b64(&signature) })
    }
}

const REPLY_KINDS: &[&str] = &[
    "prepared", "pending-list", "review", "management-review", "registration-absent", "authorization", "directory", "session",
    "session-closed", "receipt", "ticket", "safety-subscribed", "safety-round", "safety-result", "safety-event", "safety-state",
    "owner-delegation", "owner-recovery", "owner-recovery-round", "owner-recovery-list", "owner-recovery-absent", "join-notices",
    "join-revoked", "phone-invite-ready", "phone-invite-approved", "phone-invite-redeemed", "error",
];

#[derive(Clone, Debug)]
pub struct Reply {
    pub kind: String,
    pub request_id: String,
    pub issued_at: u64,
    pub envelope: Envelope,
    pub value: Value,
}

impl Reply {
    /// The issuer's signature over `[2, kind, id, at, payload]`; with a request id, also that exact request and a fresh time.
    pub fn verify(envelope: &Envelope, authority: &Authority, request_id: Option<&str>, now_ms: u64) -> Result<Self, AccessError> {
        let data = unb64(&envelope.payload, 65_536)?;
        let signature = unb64(&envelope.signature, 86)?;
        if data.len() > 48_000 || !verify(&authority.issuer, &[RESPONSE_DOMAIN, &data].concat(), &signature) {
            return Err(AccessError::InvalidSignature);
        }
        let fields: Value = serde_json::from_slice(&data).map_err(|_| AccessError::InvalidSignature)?;
        let fields = fields.as_array().filter(|f| f.len() == 5).ok_or(AccessError::InvalidSignature)?;
        let kind = fields[1].as_str().filter(|k| REPLY_KINDS.contains(k)).ok_or(AccessError::InvalidSignature)?;
        if integer(&fields[0]).ok() != Some(2) {
            return Err(AccessError::InvalidSignature);
        }
        let reply_id = id(&fields[2])?;
        let at = integer(&fields[3])?;
        if at > now_ms + SKEW_MS {
            return Err(AccessError::Expired);
        }
        if let Some(expected) = request_id {
            if reply_id != expected || at + SKEW_MS < now_ms {
                return Err(AccessError::WrongRequest);
            }
        }
        if kind == "error" {
            let code = object(&fields[4], &["code"])?["code"].as_str().ok_or(AccessError::Malformed)?;
            if code.is_empty() || code.len() > 80 || !code.bytes().all(|b| b.is_ascii_uppercase() || b == b'_') {
                return Err(AccessError::Malformed);
            }
            return Err(AccessError::Service(code.to_owned()));
        }
        Ok(Reply { kind: kind.to_owned(), request_id: reply_id, issued_at: at, envelope: envelope.clone(), value: fields[4].clone() })
    }

    pub fn authorization(&self, authority: &Authority, now_ms: u64) -> Result<Authorization, AccessError> {
        if self.kind != "authorization" {
            return Err(AccessError::Malformed);
        }
        Authorization::checked(&self.value, self, authority, now_ms)
    }

    /// Every current member, all in `community_id`, none repeated.
    pub fn directory(&self, authority: &Authority, community_id: &str, now_ms: u64) -> Result<Vec<Authorization>, AccessError> {
        let values = self.value.as_array().filter(|v| self.kind == "directory" && !v.is_empty() && v.len() <= 32).ok_or(AccessError::Malformed)?;
        let result = values.iter().map(|v| Authorization::checked(v, self, authority, now_ms)).collect::<Result<Vec<_>, _>>()?;
        let distinct = |f: fn(&Authorization) -> &str| {
            let mut seen: Vec<&str> = result.iter().map(f).collect();
            seen.sort_unstable();
            seen.windows(2).all(|w| w[0] != w[1])
        };
        if !result.iter().all(|a| a.community_id == community_id)
            || !distinct(|a| &a.enrollment_id)
            || !distinct(|a| &a.device_id)
            || !distinct(|a| &a.public_key)
        {
            return Err(AccessError::WrongCommunity);
        }
        Ok(result)
    }

    /// A desktop's own screen client ticket (`relayTicket(for:connectionId:purpose:.screen,role:.client)`).
    pub fn screen_client_ticket(&self, own: &Authorization, connection_id: &str, now_ms: u64) -> Result<RelayTicket, AccessError> {
        if self.kind != "ticket" || !own.is_current(now_ms) {
            return Err(AccessError::Expired);
        }
        let o = object(&self.value, &[
            "version", "ticketId", "communityId", "enrollmentId", "deviceId", "deviceKind", "connectionId", "publicKey", "purpose", "role",
            "sessionId", "revision", "issuedAt", "expiresAt", "leaseExpiresAt",
        ])?;
        let ticket = RelayTicket {
            ticket_id: id(&o["ticketId"])?,
            community_id: id(&o["communityId"])?,
            enrollment_id: id(&o["enrollmentId"])?,
            device_id: id(&o["deviceId"])?,
            connection_id: id(&o["connectionId"])?,
            public_key: key_text(&o["publicKey"])?,
            revision: integer(&o["revision"])?,
            issued_at: integer(&o["issuedAt"])?,
            expires_at: integer(&o["expiresAt"])?,
            lease_expires_at: integer(&o["leaseExpiresAt"])?,
            envelope: self.envelope.clone(),
        };
        let t = &ticket;
        if integer(&o["version"])? != 1
            || o["deviceKind"] != "desktop"
            || o["purpose"] != "screen"
            || o["role"] != "client"
            || !o["sessionId"].is_null()
            || own.device_kind != DeviceKind::Desktop
            || t.ticket_id != self.request_id
            || t.community_id != own.community_id
            || t.enrollment_id != own.enrollment_id
            || t.device_id != own.device_id
            || t.connection_id != connection_id
            || t.public_key != own.public_key
            || t.revision != own.revision
            || t.issued_at != self.issued_at
            || t.expires_at <= now_ms
            || t.expires_at > t.issued_at + 30_000
            || t.expires_at > t.lease_expires_at
            || t.lease_expires_at <= now_ms
            || t.lease_expires_at > t.issued_at + LEASE_MS
        {
            return Err(AccessError::WrongCommunity);
        }
        Ok(ticket)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DeviceKind {
    Desktop,
    Mobile,
}

/// The issuer's order (`CAPABILITIES` in accessProtocol.ts, `CommunityCapability.allCases`).
pub const CAPABILITIES: &[&str] = &[
    "screen.view", "screen.control", "screen.receive.view", "screen.receive.control", "agent.communicate", "teams.run",
    "computer-use.agent-settings", "computer-use.browser", "screen.desktop-trust", "screen.owner-delegation",
];

/// The issuer's capability rules; the list must already be in its canonical order.
pub fn normalized_capabilities(values: &[String], kind: DeviceKind) -> Result<Vec<String>, AccessError> {
    let has = |c: &str| values.iter().any(|v| v == c);
    let mut unique = values.to_vec();
    unique.sort();
    unique.dedup();
    let ok = !values.is_empty()
        && unique.len() == values.len()
        && values.iter().all(|v| CAPABILITIES.contains(&v.as_str()))
        && (kind != DeviceKind::Mobile
            || !["screen.receive.view", "screen.receive.control", "screen.desktop-trust", "screen.owner-delegation"].iter().any(|c| has(c)))
        && (!has("screen.desktop-trust") || has("screen.view") || has("screen.receive.view"))
        && (!has("screen.owner-delegation") || (has("screen.desktop-trust") && has("screen.receive.view") && has("screen.receive.control")))
        && (!has("screen.control") || has("screen.view"))
        && (!has("screen.receive.control") || has("screen.receive.view"));
    if !ok {
        return Err(AccessError::Malformed);
    }
    Ok(CAPABILITIES.iter().filter(|c| has(c)).map(|c| c.to_string()).collect())
}

/// An issuer-signed member credential (`CommunityAuthorization`), valid for at most 90 seconds.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Authorization {
    pub version: u64,
    pub authentication_policy: Option<String>,
    pub community_id: String,
    pub profile_id: String,
    pub enrollment_id: String,
    pub device_id: String,
    pub device_kind: DeviceKind,
    pub name: String,
    pub host_public_key: String,
    /// The operation key: it signs a desktop's access requests, relay proofs and handshake finish.
    pub public_key: String,
    pub biometric_public_key: String,
    pub control_key: Option<String>,
    pub agent_device_id: Option<String>,
    pub capabilities: Vec<String>,
    pub revision: u64,
    pub key_epoch: u64,
    pub issued_at: u64,
    pub expires_at: u64,
    /// The whole signed reply this credential came from; protocol 6 sends it verbatim.
    pub envelope: Envelope,
}

impl Authorization {
    pub fn is_current(&self, now_ms: u64) -> bool {
        now_ms < self.expires_at
    }
    pub fn has(&self, capability: &str) -> bool {
        self.capabilities.iter().any(|c| c == capability)
    }

    pub(crate) fn checked(value: &Value, reply: &Reply, authority: &Authority, now_ms: u64) -> Result<Self, AccessError> {
        let version = integer(value.get("version").ok_or(AccessError::Malformed)?)?;
        let mut keys = vec![
            "version", "communityId", "profileId", "enrollmentId", "deviceId", "deviceKind", "name", "hostPublicKey", "publicKey",
            "biometricPublicKey", "controlKey", "agentDeviceId", "capabilities", "revision", "keyEpoch", "issuedAt", "expiresAt",
        ];
        if version == 2 {
            keys.push("authenticationPolicy");
        }
        let o: &Map<String, Value> = object(value, &keys)?;
        let device_kind = match o["deviceKind"].as_str() {
            Some("desktop") => DeviceKind::Desktop,
            Some("mobile") => DeviceKind::Mobile,
            _ => return Err(AccessError::Malformed),
        };
        let optional = |v: &Value, f: fn(&Value) -> Result<String, AccessError>| if v.is_null() { Ok(None) } else { f(v).map(Some) };
        let capabilities: Vec<String> = o["capabilities"]
            .as_array()
            .ok_or(AccessError::Malformed)?
            .iter()
            .map(|c| c.as_str().map(str::to_owned).ok_or(AccessError::Malformed))
            .collect::<Result<_, _>>()?;
        let a = Authorization {
            version,
            authentication_policy: if version == 2 { Some(o["authenticationPolicy"].as_str().ok_or(AccessError::Malformed)?.to_owned()) } else { None },
            community_id: id(&o["communityId"])?,
            profile_id: id(&o["profileId"])?,
            enrollment_id: id(&o["enrollmentId"])?,
            device_id: id(&o["deviceId"])?,
            device_kind,
            name: o["name"].as_str().ok_or(AccessError::Malformed)?.to_owned(),
            host_public_key: key_text(&o["hostPublicKey"])?,
            public_key: key_text(&o["publicKey"])?,
            biometric_public_key: key_text(&o["biometricPublicKey"])?,
            control_key: optional(&o["controlKey"], key_text)?,
            agent_device_id: optional(&o["agentDeviceId"], id)?,
            capabilities,
            revision: integer(&o["revision"])?,
            key_epoch: integer(&o["keyEpoch"])?,
            issued_at: integer(&o["issuedAt"])?,
            expires_at: integer(&o["expiresAt"])?,
            envelope: reply.envelope.clone(),
        };
        let policy_ok = match (a.version, a.authentication_policy.as_deref()) {
            (1, None) => true,
            (2, Some(MACOS_OWNER_PRESENCE_POLICY)) => a.device_kind == DeviceKind::Desktop,
            _ => false,
        };
        let mut bound = vec![&a.public_key, &a.biometric_public_key, &a.host_public_key];
        bound.extend(a.control_key.as_ref());
        let distinct_keys = (0..bound.len()).all(|i| (i + 1..bound.len()).all(|j| bound[i] != bound[j]));
        let needs_agent = a.has("agent.communicate") || a.has("teams.run");
        let needs_control = needs_agent || a.has("computer-use.agent-settings") || a.has("computer-use.browser");
        if !policy_ok
            || a.profile_id != authority.profile_id
            || !is_name(&a.name)
            || !distinct_keys
            || (a.device_kind == DeviceKind::Mobile && (a.control_key.is_some() || a.agent_device_id.is_some()))
            || (a.device_kind == DeviceKind::Desktop && needs_agent && a.agent_device_id.is_none())
            || (a.device_kind == DeviceKind::Desktop && needs_control && a.control_key.is_none())
            || a.revision == 0
            || a.key_epoch == 0
            || a.issued_at != reply.issued_at
            || a.expires_at <= now_ms
            || a.expires_at > a.issued_at + LEASE_MS
            || normalized_capabilities(&a.capabilities, a.device_kind)? != a.capabilities
        {
            return Err(AccessError::Expired);
        }
        Ok(a)
    }
}

/// Both ends are desktops that each carry `screen.desktop-trust` (`CommunityDesktopScreenTrust.verified`).
/// Per the 2026-11-08 decision, a Windows Viewer sends input only under this trust.
pub fn desktop_trust(controller: &Authorization, receiver: &Authorization) -> bool {
    controller.device_kind == DeviceKind::Desktop
        && receiver.device_kind == DeviceKind::Desktop
        && controller.community_id == receiver.community_id
        && controller.profile_id == receiver.profile_id
        && controller.device_id != receiver.device_id
        && controller.has("screen.desktop-trust")
        && receiver.has("screen.desktop-trust")
        && controller.has("screen.view")
        && receiver.has("screen.receive.view")
}

/// A one-connection relay admission ticket. `envelope` goes in the WSS `Authorization` header.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RelayTicket {
    pub ticket_id: String,
    pub community_id: String,
    pub enrollment_id: String,
    pub device_id: String,
    pub connection_id: String,
    pub public_key: String,
    pub revision: u64,
    pub issued_at: u64,
    pub expires_at: u64,
    pub lease_expires_at: u64,
    pub envelope: Envelope,
}

impl RelayTicket {
    pub fn authorization_header(&self) -> String {
        format!("AgentsToZ {}.{}", self.envelope.payload, self.envelope.signature)
    }
}

/// A mobile's issuer-signed use session (`CommunityUseSession`): the RAM key that signs its protocol 6 finish.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UseSession {
    pub community_id: String,
    pub enrollment_id: String,
    pub session_id: String,
    pub public_key: String,
    pub capabilities: Vec<String>,
    pub revision: u64,
    pub sequence: u64,
    pub last_human_at: u64,
    pub idle_expires_at: u64,
    pub issued_at: u64,
    pub expires_at: u64,
    pub envelope: Envelope,
}

impl UseSession {
    pub fn has(&self, capability: &str) -> bool {
        self.capabilities.iter().any(|c| c == capability)
    }
}

impl Reply {
    /// `CommunityAccessReply.session(for:now:)`: the use session of exactly this mobile authorization.
    pub fn session(&self, authorization: &Authorization, now_ms: u64) -> Result<UseSession, AccessError> {
        if self.kind != "session" || authorization.device_kind != DeviceKind::Mobile {
            return Err(AccessError::Malformed);
        }
        let o = object(&self.value, &[
            "version", "communityId", "enrollmentId", "sessionId", "publicKey", "capabilities", "revision", "sequence", "lastHumanAt",
            "idleExpiresAt", "issuedAt", "expiresAt",
        ])?;
        let capabilities: Vec<String> = o["capabilities"]
            .as_array()
            .ok_or(AccessError::Malformed)?
            .iter()
            .map(|c| c.as_str().map(str::to_owned).ok_or(AccessError::Malformed))
            .collect::<Result<_, _>>()?;
        let s = UseSession {
            community_id: o["communityId"].as_str().ok_or(AccessError::Malformed)?.to_owned(),
            enrollment_id: o["enrollmentId"].as_str().ok_or(AccessError::Malformed)?.to_owned(),
            session_id: id(&o["sessionId"])?,
            public_key: key_text(&o["publicKey"])?,
            capabilities,
            revision: integer(&o["revision"])?,
            sequence: integer(&o["sequence"])?,
            last_human_at: integer(&o["lastHumanAt"])?,
            idle_expires_at: integer(&o["idleExpiresAt"])?,
            issued_at: integer(&o["issuedAt"])?,
            expires_at: integer(&o["expiresAt"])?,
            envelope: self.envelope.clone(),
        };
        let subset = s.capabilities.iter().all(|c| authorization.has(c));
        if integer(&o["version"])? != 1
            || s.community_id != authorization.community_id
            || s.enrollment_id != authorization.enrollment_id
            || s.revision != authorization.revision
            || s.issued_at != self.issued_at
            || s.last_human_at > self.issued_at
            || s.idle_expires_at <= s.last_human_at
            || s.idle_expires_at > s.last_human_at + 3_600_000
            || s.expires_at <= now_ms
            || s.expires_at > (s.issued_at + LEASE_MS).min(s.idle_expires_at)
            || s.public_key == authorization.public_key
            || s.public_key == authorization.biometric_public_key
            || !subset
            || normalized_capabilities(&s.capabilities, DeviceKind::Mobile)? != s.capabilities
        {
            return Err(AccessError::WrongCommunity);
        }
        Ok(s)
    }

    /// A receiver's own screen host ticket (`relayTicket(for:connectionId:purpose:.screen,role:.host)`): bound to its host key.
    pub fn screen_host_ticket(&self, own: &Authorization, connection_id: &str, now_ms: u64) -> Result<RelayTicket, AccessError> {
        if self.kind != "ticket" || !own.is_current(now_ms) {
            return Err(AccessError::Expired);
        }
        let o = object(&self.value, &[
            "version", "ticketId", "communityId", "enrollmentId", "deviceId", "deviceKind", "connectionId", "publicKey", "purpose", "role",
            "sessionId", "revision", "issuedAt", "expiresAt", "leaseExpiresAt",
        ])?;
        let t = RelayTicket {
            ticket_id: id(&o["ticketId"])?,
            community_id: id(&o["communityId"])?,
            enrollment_id: id(&o["enrollmentId"])?,
            device_id: id(&o["deviceId"])?,
            connection_id: id(&o["connectionId"])?,
            public_key: key_text(&o["publicKey"])?,
            revision: integer(&o["revision"])?,
            issued_at: integer(&o["issuedAt"])?,
            expires_at: integer(&o["expiresAt"])?,
            lease_expires_at: integer(&o["leaseExpiresAt"])?,
            envelope: self.envelope.clone(),
        };
        if integer(&o["version"])? != 1
            || o["deviceKind"] != "desktop"
            || o["purpose"] != "screen"
            || o["role"] != "host"
            || !o["sessionId"].is_null()
            || own.device_kind != DeviceKind::Desktop
            || !own.has("screen.receive.view")
            || t.ticket_id != self.request_id
            || t.community_id != own.community_id
            || t.enrollment_id != own.enrollment_id
            || t.device_id != own.device_id
            || t.connection_id != connection_id
            || t.public_key != own.host_public_key
            || t.revision != own.revision
            || t.issued_at != self.issued_at
            || t.expires_at <= now_ms
            || t.expires_at > t.issued_at + 30_000
            || t.expires_at > t.lease_expires_at
            || t.lease_expires_at <= now_ms
            || t.lease_expires_at > t.issued_at + LEASE_MS
        {
            return Err(AccessError::WrongCommunity);
        }
        Ok(t)
    }
}

/// `CommunityMobileControlPolicy.authorizationDigest` (the Auth15 digest, plus the policy for version 2): lowercase
/// SHA-256 hex of the UTF-8 JSON array `[version, communityId, profileId, enrollmentId, deviceId, agentDeviceId,
/// deviceKind, name, hostPublicKey, publicKey, biometricPublicKey, controlKey, capabilities, revision, keyEpoch(, policy)]`.
pub fn authorization_digest(a: &Authorization) -> String {
    let kind = if a.device_kind == DeviceKind::Desktop { "desktop" } else { "mobile" };
    let mut values = vec![
        json!(a.version),
        json!(a.community_id),
        json!(a.profile_id),
        json!(a.enrollment_id),
        json!(a.device_id),
        json!(a.agent_device_id),
        json!(kind),
        json!(a.name),
        json!(a.host_public_key),
        json!(a.public_key),
        json!(a.biometric_public_key),
        json!(a.control_key),
        json!(a.capabilities),
        json!(a.revision),
        json!(a.key_epoch),
    ];
    if let Some(policy) = &a.authentication_policy {
        values.push(json!(policy));
    }
    hex(&crate::sha256(&serde_json::to_vec(&Value::Array(values)).expect("JSON values serialize")))
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The requests a receiving desktop makes, all signed by its **host** key with its enrollment as actor
/// (`ScreenCommunityBroker.receiverRequest`, `safetyPoll`, `safetyEvent`).
pub mod receiver {
    use super::*;

    pub fn status(own: &Authorization, now_ms: u64) -> Result<AccessRequest, AccessError> {
        AccessRequest::new("receiver-status", Some(&own.enrollment_id), vec![json!(own.community_id)], now_ms)
    }
    pub fn directory(own: &Authorization, now_ms: u64) -> Result<AccessRequest, AccessError> {
        AccessRequest::new("receiver-directory", Some(&own.enrollment_id), vec![json!(own.community_id)], now_ms)
    }
    pub fn ticket(own: &Authorization, connection_id: &str, now_ms: u64) -> Result<AccessRequest, AccessError> {
        if !is_id(connection_id) {
            return Err(AccessError::Malformed);
        }
        AccessRequest::new("receiver-ticket", Some(&own.enrollment_id), vec![json!(own.community_id), json!(connection_id)], now_ms)
    }
    pub fn session(own: &Authorization, mobile_enrollment: &str, session_id: &str, now_ms: u64) -> Result<AccessRequest, AccessError> {
        if !is_id(mobile_enrollment) || !is_id(session_id) {
            return Err(AccessError::Malformed);
        }
        AccessRequest::new(
            "receiver-session",
            Some(&own.enrollment_id),
            vec![json!(own.community_id), json!(mobile_enrollment), json!(session_id)],
            now_ms,
        )
    }
    /// `receiver-safety-event` `[communityId, activationId, eventId, kind, actor]`, kind `connection|enrollment|security`.
    pub fn safety_event(own: &Authorization, activation_id: &str, kind: &str, actor: Option<&str>, now_ms: u64) -> Result<AccessRequest, AccessError> {
        if !["connection", "enrollment", "security"].contains(&kind) || !is_id(activation_id) || actor.is_some_and(|a| !is_id(a)) {
            return Err(AccessError::Malformed);
        }
        AccessRequest::new(
            "receiver-safety-event",
            Some(&own.enrollment_id),
            vec![json!(own.community_id), json!(activation_id), json!(crate::value::new_id()), json!(kind), json!(actor)],
            now_ms,
        )
    }
}

/// The three requests a desktop Viewer makes, all signed by its operation key.
pub mod viewer {
    use super::*;

    pub fn authorization(own_enrollment: &str, community: &str, now_ms: u64) -> Result<AccessRequest, AccessError> {
        AccessRequest::new("authorization", Some(own_enrollment), vec![json!(community)], now_ms)
    }
    pub fn directory(own_enrollment: &str, community: &str, now_ms: u64) -> Result<AccessRequest, AccessError> {
        AccessRequest::new("directory", Some(own_enrollment), vec![json!(community), Value::Null], now_ms)
    }
    pub fn screen_ticket(own_enrollment: &str, community: &str, connection_id: &str, now_ms: u64) -> Result<AccessRequest, AccessError> {
        AccessRequest::new("relay-ticket", Some(own_enrollment), vec![json!(community), json!("screen"), json!(connection_id), json!("client"), Value::Null], now_ms)
    }
}
