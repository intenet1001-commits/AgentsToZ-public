//! Registering this Windows PC as a community desktop (`CommunityAccessPlan`, `prepare`, `status`,
//! `recover-registration` in ScreenControlCore and accessRegistry.ts).
//!
//! The plan is version 1 (no authentication policy, DESIGN.md 「사용자 결정」): the Worker's v2 policy is macOS only.
//! The TPM host key signs these requests. An OPS plan also binds the service's component key and the agent
//! device ID. A person approves the request on a community management device.
//!
//! A `prepare` is journaled before it leaves (`in_flight`). An answer that was lost is never replaced by a second
//! prepare: it is read back with `recover-registration` (the original attached), which says registered, pending or
//! absent (`CommunityRegistrationLookup`).

use serde_json::{json, Map, Value};

use crate::access::{normalized_capabilities, AccessError, AccessRequest, Authority, Authorization, DeviceKind, Envelope, Reply, Signer};
use crate::value::{b64, id, integer, is_id, is_name, key, object};

/// What a Windows Viewer asks for: view, control, and device trust (control needs trust on both ends, DESIGN.md).
pub const VIEWER_CAPABILITIES: &[&str] = &["screen.view", "screen.control", "screen.desktop-trust"];
/// `ACCESS_PLAN_MS` bound the Worker gives a pending request.
const PLAN_MS: u64 = 600_000;

/// How much of the sidecar's portal.json `portal_agent_device_id` reads. The file also holds the synced portal `items`,
/// which grow with use (about 30 KB on a long-used Mac on 2026-12-06), and the sidecar reads it whole; this bounds memory.
pub const PORTAL_MAX_BYTES: u64 = 8 * 1024 * 1024;

/// Why `portal_agent_device_id` gave no ID. Nothing is guessed in either case.
#[derive(Debug)]
pub enum PortalDeviceIdError {
    /// The file could not be read.
    Unreadable(std::io::Error),
    /// Past `PORTAL_MAX_BYTES`, not JSON, or no lowercase UUID `deviceId`.
    Unconfirmed,
}

/// The agent device ID of an OPS plan (`AccessPlan::with_ops`) the way the bundled sidecar's community identity reads
/// it: portal.json's `deviceId` and nothing else (api-server.ts `identity()`), so the plan names the device the sidecar
/// later presents. No fallback to portal-device-identity.json: an ID the sidecar does not read would trip
/// COMMUNITY_COMPONENT_IDENTITY_MISMATCH. A lowercase canonical UUID only (`value::id`).
pub fn portal_agent_device_id(file: impl std::io::Read) -> Result<String, PortalDeviceIdError> {
    use std::io::Read;
    let mut bytes = Vec::new();
    file.take(PORTAL_MAX_BYTES + 1).read_to_end(&mut bytes).map_err(PortalDeviceIdError::Unreadable)?;
    if bytes.len() as u64 > PORTAL_MAX_BYTES {
        return Err(PortalDeviceIdError::Unconfirmed);
    }
    serde_json::from_slice::<Value>(&bytes)
        .ok()
        .and_then(|portal| id(&portal["deviceId"]).ok())
        .ok_or(PortalDeviceIdError::Unconfirmed)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ComponentEnrollment {
    pub control_key: String,
    pub agent_device_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AccessPlan {
    pub profile_id: String,
    pub device_id: String,
    pub name: String,
    pub host_key: String,
    pub biometric_key: String,
    pub operation_key: String,
    pub component: Option<ComponentEnrollment>,
    pub capabilities: Vec<String>,
}

impl AccessPlan {
    /// A version-1 desktop Viewer plan. The component service is enrolled separately.
    pub fn desktop(profile_id: &str, device_id: &str, name: &str, host: &[u8; 65], owner: &[u8; 65], operation: &[u8; 65], capabilities: &[&str]) -> Result<Self, AccessError> {
        let caps: Vec<String> = capabilities.iter().map(|c| c.to_string()).collect();
        let plan = Self {
            profile_id: profile_id.into(),
            device_id: device_id.into(),
            name: name.into(),
            host_key: b64(host),
            biometric_key: b64(owner),
            operation_key: b64(operation),
            component: None,
            capabilities: normalized_capabilities(&caps, DeviceKind::Desktop)?,
        };
        plan.validate()?;
        Ok(plan)
    }

    /// Extends the same desktop identity with the local service's OPS key.
    pub fn with_ops(mut self, control_key: &str, agent_device_id: &str) -> Result<Self, AccessError> {
        let component = ComponentEnrollment {
            control_key: control_key.to_owned(),
            agent_device_id: agent_device_id.to_owned(),
        };
        if self.component.as_ref().is_some_and(|existing| existing != &component) {
            return Err(AccessError::WrongCommunity);
        }
        self.component = Some(component);
        for capability in ["agent.communicate", "teams.run", "computer-use.agent-settings"] {
            if !self.capabilities.iter().any(|existing| existing == capability) {
                self.capabilities.push(capability.into());
            }
        }
        self.capabilities = normalized_capabilities(&self.capabilities, DeviceKind::Desktop)?;
        self.validate()?;
        Ok(self)
    }

    fn validate(&self) -> Result<(), AccessError> {
        if !is_id(&self.profile_id) || !is_id(&self.device_id) || !is_name(&self.name)
            || normalized_capabilities(&self.capabilities, DeviceKind::Desktop)? != self.capabilities
        {
            return Err(AccessError::Malformed);
        }
        let mut keys = vec![&self.host_key, &self.biometric_key, &self.operation_key];
        if let Some(component) = &self.component {
            if !is_id(&component.agent_device_id) {
                return Err(AccessError::Malformed);
            }
            keys.push(&component.control_key);
        } else if self.capabilities.iter().any(|capability| {
            matches!(
                capability.as_str(),
                "agent.communicate" | "teams.run" | "computer-use.agent-settings" | "computer-use.browser"
            )
        }) {
            return Err(AccessError::Malformed);
        }
        for (index, value) in keys.iter().enumerate() {
            key(value)?;
            if keys[..index].contains(value) {
                return Err(AccessError::Malformed);
            }
        }
        Ok(())
    }

    fn component_values(&self) -> (Option<&str>, Option<&str>) {
        match &self.component {
            Some(component) => (Some(&component.control_key), Some(&component.agent_device_id)),
            None => (None, None),
        }
    }

    pub fn to_value(&self) -> Value {
        let (control_key, agent_device_id) = self.component_values();
        json!({
            "version": 1, "profileId": self.profile_id, "deviceId": self.device_id, "name": self.name, "kind": "desktop",
            "hostKey": self.host_key, "biometricKey": self.biometric_key, "operationKey": self.operation_key,
            "controlKey": control_key, "agentDeviceId": agent_device_id, "capabilities": self.capabilities,
        })
    }

    pub fn from_value(value: &Value) -> Result<Self, AccessError> {
        let o = object(value, &["version", "profileId", "deviceId", "name", "kind", "hostKey", "biometricKey", "operationKey", "controlKey", "agentDeviceId", "capabilities"])?;
        if integer(&o["version"])? != 1 || o["kind"] != "desktop" {
            return Err(AccessError::Malformed);
        }
        let text = |k: &str| o[k].as_str().map(str::to_owned).ok_or(AccessError::Malformed);
        let capabilities: Vec<String> = o["capabilities"].as_array().ok_or(AccessError::Malformed)?.iter().map(|c| c.as_str().map(str::to_owned).ok_or(AccessError::Malformed)).collect::<Result<_, _>>()?;
        let component = match (&o["controlKey"], &o["agentDeviceId"]) {
            (Value::Null, Value::Null) => None,
            (Value::String(control_key), Value::String(agent_device_id)) => Some(ComponentEnrollment {
                control_key: control_key.clone(),
                agent_device_id: agent_device_id.clone(),
            }),
            _ => return Err(AccessError::Malformed),
        };
        let plan = Self {
            profile_id: id(&o["profileId"])?,
            device_id: id(&o["deviceId"])?,
            name: text("name")?,
            host_key: text("hostKey")?,
            biometric_key: text("biometricKey")?,
            operation_key: text("operationKey")?,
            component,
            capabilities,
        };
        plan.validate()?;
        Ok(plan)
    }

    /// `sha256(JSON.stringify([version, profileId, deviceId, name, kind, hostKey, biometricKey, operationKey,
    /// controlKey, agentDeviceId, capabilities]))` in lowercase hex (`accessPlanBytes`, `CommunityAccessPlan.digest`).
    pub fn digest(&self) -> String {
        let (control_key, agent_device_id) = self.component_values();
        let bytes = serde_json::to_vec(&json!([
            1, self.profile_id, self.device_id, self.name, "desktop", self.host_key, self.biometric_key, self.operation_key,
            control_key, agent_device_id, self.capabilities,
        ]))
        .expect("JSON values serialize");
        crate::sha256(&bytes).iter().map(|b| format!("{b:02x}")).collect()
    }

    /// The issuer's credential is exactly this plan (`CommunityRegistrationLookup.registered`).
    pub fn matches(&self, a: &Authorization) -> bool {
        let (control_key, agent_device_id) = self.component_values();
        a.version == 1
            && a.authentication_policy.is_none()
            && a.profile_id == self.profile_id
            && a.device_id == self.device_id
            && a.device_kind == DeviceKind::Desktop
            && a.name == self.name
            && a.host_public_key == self.host_key
            && a.biometric_public_key == self.biometric_key
            && a.public_key == self.operation_key
            && a.control_key.as_deref() == control_key
            && a.agent_device_id.as_deref() == agent_device_id
            && a.capabilities == self.capabilities
    }
}

/// A request waiting for a management device (`kind: "prepared"`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Prepared {
    pub plan_id: String,
    pub community_id: String,
    pub digest: String,
    pub expires_at: u64,
}

// Matches ScreenControlCore's CommunityEnrollmentCode. The short code is for comparison only.
fn format_registration_code(digest: &str) -> Option<String> {
    if digest.len() != 64 || !digest.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)) {
        return None;
    }
    Some(format!("{} {} {}", &digest[..4], &digest[4..8], &digest[8..12]).to_ascii_uppercase())
}

impl Prepared {
    pub fn registration_code(&self, plan: &AccessPlan, now_ms: u64) -> Option<String> {
        if self.expires_at <= now_ms || self.digest != plan.digest() {
            return None;
        }
        format_registration_code(&self.digest)
    }

    /// The journal's `prepared`.
    fn from_value(value: &Value) -> Result<Self, AccessError> {
        let p = object(value, &["planId", "communityId", "digest", "expiresAt"])?;
        Ok(Prepared { plan_id: id(&p["planId"])?, community_id: id(&p["communityId"])?, digest: p["digest"].as_str().ok_or(AccessError::Malformed)?.into(), expires_at: integer(&p["expiresAt"])? })
    }

    fn checked(reply: &Reply, plan: &AccessPlan, now_ms: u64) -> Result<Self, AccessError> {
        if reply.kind != "prepared" {
            return Err(AccessError::WrongRequest);
        }
        let o = object(&reply.value, &["planId", "communityId", "digest", "expiresAt"])?;
        let p = Prepared {
            plan_id: id(&o["planId"])?,
            community_id: id(&o["communityId"])?,
            digest: o["digest"].as_str().ok_or(AccessError::Malformed)?.to_owned(),
            expires_at: integer(&o["expiresAt"])?,
        };
        if p.digest != plan.digest() || p.expires_at <= now_ms || p.expires_at > reply.issued_at + PLAN_MS {
            return Err(AccessError::WrongCommunity);
        }
        Ok(p)
    }
}

/// What the issuer says about this plan.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Lookup {
    Registered(Authorization, Option<Envelope>),
    Pending(Prepared),
    /// No request and no member for this plan: a person may ask again.
    Absent,
}

/// `CommunityRegistrationLookup.verify` for a `recover-registration` or `status` reply.
pub fn lookup(reply: &Reply, authority: &Authority, plan: &AccessPlan, now_ms: u64) -> Result<Lookup, AccessError> {
    match reply.kind.as_str() {
        "authorization" => {
            let a = reply.authorization(authority, now_ms)?;
            if !plan.matches(&a) {
                return Err(AccessError::WrongCommunity);
            }
            let grant = plan.component.as_ref().map(|_| reply.envelope.clone());
            Ok(Lookup::Registered(a, grant))
        }
        "prepared" => Prepared::checked(reply, plan, now_ms).map(Lookup::Pending),
        "registration-absent" => {
            let o = object(&reply.value, &["communityId", "profileId", "deviceId", "planDigest", "originalRequestId", "originalRequestHash", "originalIssuedAt"])?;
            id(&o["communityId"])?;
            if o["profileId"] != plan.profile_id.as_str() || o["deviceId"] != plan.device_id.as_str() || o["planDigest"] != plan.digest().as_str() || reply.issued_at > now_ms + 5_000 {
                return Err(AccessError::WrongCommunity);
            }
            let none = o["originalRequestId"].is_null() && o["originalRequestHash"].is_null() && o["originalIssuedAt"].is_null();
            let hash_ok = o["originalRequestHash"].as_str().is_some_and(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));
            let some = id(&o["originalRequestId"]).is_ok() && hash_ok && integer(&o["originalIssuedAt"]).is_ok_and(|at| reply.issued_at > at + 60_000);
            if !(none || some) {
                return Err(AccessError::WrongCommunity);
            }
            Ok(Lookup::Absent)
        }
        _ => Err(AccessError::WrongRequest),
    }
}

/// The three registration requests, all actor `null` and signed by the plan's host key.
pub fn prepare_request(plan: &AccessPlan, now_ms: u64) -> Result<AccessRequest, AccessError> {
    AccessRequest::new("prepare", None, vec![plan.to_value()], now_ms)
}
pub fn status_request(plan_id: &str, now_ms: u64) -> Result<AccessRequest, AccessError> {
    AccessRequest::new("status", None, vec![json!(plan_id)], now_ms)
}
pub fn recover_request(plan: &AccessPlan, original: Option<&Envelope>, now_ms: u64) -> Result<AccessRequest, AccessError> {
    let mut args = vec![plan.to_value()];
    args.extend(original.map(Envelope::to_value));
    AccessRequest::new("recover-registration", None, args, now_ms)
}

/// Whether an error leaves the outcome of a sent mutation unknown. A signed refusal is definite.
pub fn outcome_unknown(error: &AccessError) -> bool {
    !matches!(error, AccessError::Service(code) if code != "UNAVAILABLE")
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Enrolled {
    pub enrollment_id: String,
    pub community_id: String,
}

impl Enrolled {
    /// The journal's `enrolled`.
    fn from_value(value: &Value) -> Result<Self, AccessError> {
        let e = object(value, &["enrollmentId", "communityId"])?;
        Ok(Enrolled { enrollment_id: id(&e["enrollmentId"])?, community_id: id(&e["communityId"])? })
    }
}

/// A journal field that may be `null`.
fn optional(v: &Value) -> Option<&Value> {
    (!v.is_null()).then_some(v)
}

/// What this PC keeps between runs. Only public values: the private keys stay in the TPM.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct EnrollmentState {
    /// This PC's community device id, made once.
    pub device_id: String,
    pub plan: Option<AccessPlan>,
    pub prepared: Option<Prepared>,
    /// A signed `prepare` whose answer was not read. Never sent again; only read back.
    pub in_flight: Option<Envelope>,
    pub enrolled: Option<Enrolled>,
    /// The exact issuer response for an OPS plan. Reverify before using it for the service.
    component_grant: Option<Envelope>,
}

impl EnrollmentState {
    pub fn new(device_id: String) -> Self {
        EnrollmentState { device_id, ..Default::default() }
    }

    /// Projects a version 2–4 journal's approved Viewer plan into a read-only snapshot (see `LegacyJournal`; a write
    /// first rewrites the file as version 1 with `upgrade_legacy`). A requested upgrade is not an approval. Starting a
    /// session still requires Windows Hello, the existing TPM key, and fresh authorization from the issuer.
    pub fn approved_viewer_snapshot(value: &Value, profile_id: &str) -> Result<Self, AccessError> {
        let version = value.get("version").and_then(Value::as_u64).ok_or(AccessError::Malformed)?;
        let mut fields = vec!["version", "deviceId", "plan", "prepared", "inFlight", "enrolled", "approvedPlan"];
        match version {
            2 => {}
            3 => fields.push("approvalReceipt"),
            4 => fields.extend(["approvalReceipt", "controlPreparation"]),
            _ => return Err(AccessError::Malformed),
        }
        let saved = object(value, &fields)?;
        let device_id = id(&saved["deviceId"])?;
        let approved = AccessPlan::from_value(&saved["approvedPlan"])?;
        if approved.profile_id != profile_id || approved.device_id != device_id
            || !approved.capabilities.iter().any(|capability| capability == "screen.view")
        {
            return Err(AccessError::WrongCommunity);
        }
        let enrolled = object(&saved["enrolled"], &["enrollmentId", "communityId"])?;
        let mut state = Self::new(device_id);
        state.plan = Some(approved);
        state.enrolled = Some(Enrolled {
            enrollment_id: id(&enrolled["enrollmentId"])?,
            community_id: id(&enrolled["communityId"])?,
        });
        Ok(state)
    }

    pub fn to_value(&self) -> Value {
        let prepared = self.prepared.as_ref().map(|p| json!({"planId": p.plan_id, "communityId": p.community_id, "digest": p.digest, "expiresAt": p.expires_at}));
        let mut value = json!({
            "version": 1,
            "deviceId": self.device_id,
            "plan": self.plan.as_ref().map(AccessPlan::to_value),
            "prepared": prepared,
            "inFlight": self.in_flight.as_ref().map(Envelope::to_value),
            "enrolled": self.enrolled.as_ref().map(|e| json!({"enrollmentId": e.enrollment_id, "communityId": e.community_id})),
        });
        if let Some(grant) = &self.component_grant {
            value["componentGrant"] = grant.to_value();
        }
        value
    }

    pub fn from_value(value: &Value) -> Result<Self, AccessError> {
        let mut keys = vec!["version", "deviceId", "plan", "prepared", "inFlight", "enrolled"];
        if value.get("componentGrant").is_some() {
            keys.push("componentGrant");
        }
        let o: &Map<String, Value> = object(value, &keys)?;
        if integer(&o["version"])? != 1 {
            return Err(AccessError::Malformed);
        }
        let prepared = optional(&o["prepared"]).map(Prepared::from_value).transpose()?;
        let enrolled = optional(&o["enrolled"]).map(Enrolled::from_value).transpose()?;
        let state = EnrollmentState {
            device_id: id(&o["deviceId"])?,
            plan: optional(&o["plan"]).map(AccessPlan::from_value).transpose()?,
            prepared,
            in_flight: optional(&o["inFlight"]).map(Envelope::from_value).transpose()?,
            enrolled,
            component_grant: o.get("componentGrant").map(Envelope::from_value).transpose()?,
        };
        if state.component_grant.is_some()
            && (state.enrolled.is_none() || state.prepared.is_some() || state.in_flight.is_some()
                || !state.plan.as_ref().is_some_and(|plan| plan.component.is_some() && plan.device_id == state.device_id))
        {
            return Err(AccessError::Malformed);
        }
        Ok(state)
    }

    /// The bytes the Viewer writes for this journal, once this build is shown to read them back as exactly `self`.
    pub fn journal_bytes(&self) -> Result<Vec<u8>, AccessError> {
        let bytes = serde_json::to_vec_pretty(&self.to_value()).map_err(|_| AccessError::Malformed)?;
        let read: Value = serde_json::from_slice(&bytes).map_err(|_| AccessError::Malformed)?;
        if EnrollmentState::from_value(&read)? != *self {
            return Err(AccessError::Malformed);
        }
        Ok(bytes)
    }

    /// Reads a version 2–4 journal, held to the rules of the build that wrote it (`LegacyJournal`). Version 1 and
    /// every other version are refused here; `from_value` stays the only reader of version 1.
    pub fn from_legacy(value: &Value, profile_id: &str) -> Result<LegacyJournal, AccessError> {
        let version = value.get("version").and_then(Value::as_u64).ok_or(AccessError::Malformed)?;
        let mut fields = vec!["version", "deviceId", "plan", "prepared", "inFlight", "enrolled", "approvedPlan"];
        match version {
            2 => {}
            3 => fields.push("approvalReceipt"),
            4 => fields.extend(["approvalReceipt", "controlPreparation"]),
            _ => return Err(AccessError::Malformed),
        }
        let o = object(value, &fields)?;
        let device_id = id(&o["deviceId"])?;
        // Only this community's screen plans for this device id. A plan with a control key belongs to that build's
        // own OPS preparation, which this build neither reads nor sends.
        let screen_plan = |field: &str| -> Result<Option<AccessPlan>, AccessError> {
            let Some(plan) = optional(&o[field]).map(AccessPlan::from_value).transpose()? else { return Ok(None) };
            if plan.profile_id != profile_id || plan.device_id != device_id {
                return Err(AccessError::WrongCommunity);
            }
            if plan.component.is_some() {
                return Err(AccessError::Malformed);
            }
            Ok(Some(plan))
        };
        let plan = screen_plan("plan")?;
        let approved_plan = screen_plan("approvedPlan")?;
        let prepared = optional(&o["prepared"]).map(Prepared::from_value).transpose()?;
        let in_flight = optional(&o["inFlight"]).map(Envelope::from_value).transpose()?;
        let enrolled = optional(&o["enrolled"]).map(Enrolled::from_value).transpose()?;
        // The issuer's original approval response: checked for shape only, and not carried over.
        let receipt = o.get("approvalReceipt").and_then(optional);
        if let Some(receipt) = receipt {
            let r = object(receipt, &["requestId", "envelope"])?;
            id(&r["requestId"])?;
            Envelope::from_value(&r["envelope"])?;
        }
        // A preparation journal for a user-scope Control key: never approval, and not carried over.
        if let Some(preparation) = o.get("controlPreparation").and_then(optional) {
            let c = object(preparation, &["origin", "issuerPublicKey", "profileId", "deviceId", "agentDeviceId", "publicKey"])?;
            if !c["origin"].is_string() || !c["issuerPublicKey"].is_string() {
                return Err(AccessError::Malformed);
            }
            id(&c["agentDeviceId"])?;
            if !c["publicKey"].is_null() {
                crate::value::key_text(&c["publicKey"])?;
            }
            if c["profileId"] != profile_id || c["deviceId"] != device_id.as_str() {
                return Err(AccessError::WrongCommunity);
            }
        }
        let same_keys = |a: &AccessPlan, b: &AccessPlan| a.host_key == b.host_key && a.biometric_key == b.biometric_key && a.operation_key == b.operation_key;
        if enrolled.is_some() != approved_plan.is_some()
            || receipt.is_some() && approved_plan.is_none()
            || plan.is_none() && (approved_plan.is_some() || prepared.is_some() || in_flight.is_some())
            || matches!((&plan, &approved_plan), (Some(p), Some(a)) if !same_keys(p, a))
        {
            return Err(AccessError::Malformed);
        }
        Ok(LegacyJournal { version, device_id, plan, approved: approved_plan.zip(enrolled), prepared, in_flight })
    }

    /// Whether the journal contains an issuer response for the current OPS plan.
    pub fn ops_approval_recorded(&self) -> bool {
        self.component_grant.is_some()
    }

    /// Check the persisted response against the exact enrollment and current issuer.
    /// This reads an issuer grant; local consent and service ownership are separate checks.
    pub fn current_component_grant(&self, authority: &Authority, now_ms: u64) -> Result<Option<&Envelope>, AccessError> {
        let Some(grant) = &self.component_grant else { return Ok(None) };
        let plan = self.plan.as_ref().ok_or(AccessError::Malformed)?;
        let enrolled = self.enrolled.as_ref().ok_or(AccessError::Malformed)?;
        let reply = Reply::verify(grant, authority, None, now_ms)?;
        let authorization = reply.authorization(authority, now_ms)?;
        if !plan.matches(&authorization)
            || authorization.device_id != self.device_id
            || authorization.enrollment_id != enrolled.enrollment_id
            || authorization.community_id != enrolled.community_id
        {
            return Err(AccessError::WrongCommunity);
        }
        if authorization.issued_at > now_ms || !authorization.is_current(now_ms) {
            return Err(AccessError::Expired);
        }
        Ok(Some(grant))
    }
}

/// Where a registration stands after a step.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Progress {
    Registered(Enrolled),
    Waiting(Prepared),
    /// Nothing waits; a person may send a request.
    NotRequested,
}

/// Sends a pre-signed request and returns the issuer-signed reply for exactly it (`net::post`).
pub type Post<'a> = &'a dyn Fn(&Envelope, &str) -> Result<Reply, AccessError>;
/// Persists the state; a failed write stops before anything is sent.
pub type Save<'a> = &'a mut dyn FnMut(&EnrollmentState) -> Result<(), AccessError>;

fn apply(state: &mut EnrollmentState, found: Lookup, plan: &AccessPlan) -> Progress {
    state.in_flight = None;
    match found {
        Lookup::Registered(a, grant) => {
            let enrolled = Enrolled { enrollment_id: a.enrollment_id, community_id: a.community_id };
            state.plan = Some(plan.clone());
            state.prepared = None;
            state.enrolled = Some(enrolled.clone());
            state.component_grant = grant;
            Progress::Registered(enrolled)
        }
        Lookup::Pending(p) => {
            state.prepared = Some(p.clone());
            // A pending OPS upgrade does not revoke an existing viewer enrollment.
            if plan.component.is_some() {
                state.component_grant = None;
            }
            Progress::Waiting(p)
        }
        Lookup::Absent => {
            state.prepared = None;
            // A pending OPS upgrade does not revoke an existing viewer enrollment.
            if plan.component.is_some() {
                state.component_grant = None;
            }
            Progress::NotRequested
        }
    }
}

/// Reads where the stored plan stands, sending no mutation: a lost prepare is recovered with its original attached,
/// a waiting request is asked for its status, anything else is looked up read-only.
pub fn refresh(state: &mut EnrollmentState, save: Save, authority: &Authority, host: &dyn Signer, post: Post, now_ms: u64) -> Result<Progress, AccessError> {
    let Some(plan) = state.plan.clone() else { return Ok(Progress::NotRequested) };
    let send = |request: AccessRequest| post(&request.signed(host)?, &request.id);
    let found = if let Some(original) = state.in_flight.clone() {
        lookup(&send(recover_request(&plan, Some(&original), now_ms)?)?, authority, &plan, now_ms)?
    } else if let Some(prepared) = state.prepared.clone() {
        match send(status_request(&prepared.plan_id, now_ms)?) {
            Ok(reply) => lookup(&reply, authority, &plan, now_ms)?,
            Err(AccessError::Service(code)) if code == "REQUEST_EXPIRED" && plan.component.is_some() => {
                // The issuer expires the request record even when the exact OPS plan was approved.
                lookup(&send(recover_request(&plan, None, now_ms)?)?, authority, &plan, now_ms)?
            }
            Err(AccessError::Service(code)) if code == "REQUEST_EXPIRED" => Lookup::Absent,
            Err(e) => return Err(e),
        }
    } else {
        lookup(&send(recover_request(&plan, None, now_ms)?)?, authority, &plan, now_ms)?
    };
    let progress = apply(state, found, &plan);
    save(state)?;
    Ok(progress)
}

/// A person's 「등록 요청」: first reads back anything still open; only when nothing waits does it journal and send one
/// `prepare` for `plan`. An answer that does not arrive leaves the request journaled for `refresh`.
pub fn request(state: &mut EnrollmentState, save: Save, authority: &Authority, host: &dyn Signer, plan: AccessPlan, post: Post, now_ms: u64) -> Result<Progress, AccessError> {
    plan.validate()?;
    if plan.device_id != state.device_id || plan.profile_id != authority.profile_id || b64(&host.public_key()) != plan.host_key {
        return Err(AccessError::WrongCommunity);
    }
    let same_plan = state.plan.as_ref() == Some(&plan);
    let same_enrollment = state.enrolled.as_ref().filter(|_| same_plan);
    let has_current_grant = plan.component.is_none()
        || matches!(state.current_component_grant(authority, now_ms), Ok(Some(_)));
    // An expired OPS receipt may still name an approved plan. Check it before preparing the same plan again.
    let recover_prepared = state.prepared.as_ref().is_some_and(|p| {
        p.expires_at > now_ms || (same_plan && plan.component.is_some())
    });
    if state.in_flight.is_some() || recover_prepared || (same_enrollment.is_some() && !has_current_grant)
    {
        match refresh(state, &mut *save, authority, host, post, now_ms)? {
            Progress::NotRequested => {}
            progress => return Ok(progress),
        }
    } else if let Some(enrolled) = same_enrollment {
        return Ok(Progress::Registered(enrolled.clone()));
    }
    let request = prepare_request(&plan, now_ms)?;
    let envelope = request.signed(host)?;
    state.plan = Some(plan.clone());
    state.prepared = None;
    state.component_grant = None;
    state.in_flight = Some(envelope.clone());
    save(state)?;
    match post(&envelope, &request.id) {
        Ok(reply) => {
            // Answered for exactly this request: its prepared receipt, or the authorization of an identical approved plan.
            let found = match reply.kind.as_str() {
                "prepared" => Lookup::Pending(Prepared::checked(&reply, &plan, now_ms)?),
                _ => lookup(&reply, authority, &plan, now_ms)?,
            };
            let progress = apply(state, found, &plan);
            save(state)?;
            Ok(progress)
        }
        Err(error) if !outcome_unknown(&error) => {
            state.in_flight = None;
            save(state)?;
            Err(error)
        }
        Err(error) => Err(error),
    }
}

// MARK: Older journals

/// A journal written as version 2, 3 or 4 by an unmerged Windows build (2026-11-12) that was installed on a PC. This
/// build reads and writes version 1 only; `upgrade_legacy` turns this into it for the same device ID, TPM keys and
/// enrollment. A new device ID with the same keys would be refused by the issuer (`KEY_CONFLICT`), so the file is never
/// replaced by a fresh registration. The issuer's approval receipt and a Control-key preparation are not carried over:
/// nothing in this build reads them, and the original file stays in its backup.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LegacyJournal {
    version: u64,
    device_id: String,
    /// The current or last requested plan; `prepared` and `in_flight` belong to it.
    plan: Option<AccessPlan>,
    /// The issuer-accepted plan and its enrollment, always together.
    approved: Option<(AccessPlan, Enrolled)>,
    prepared: Option<Prepared>,
    in_flight: Option<Envelope>,
}

impl LegacyJournal {
    pub fn version(&self) -> u64 {
        self.version
    }

    fn plans(&self) -> impl Iterator<Item = &AccessPlan> {
        self.plan.iter().chain(self.approved.iter().map(|(plan, _)| plan))
    }

    /// The version-1 journal when nothing the older build sent is open and it asked for nothing beyond what was
    /// accepted. Otherwise the issuer is asked first.
    fn settled(&self) -> Option<EnrollmentState> {
        if self.prepared.is_some() || self.in_flight.is_some() {
            return None;
        }
        let mut state = EnrollmentState::new(self.device_id.clone());
        match (&self.plan, &self.approved) {
            (Some(plan), Some((approved, enrolled))) if plan == approved => {
                state.plan = Some(approved.clone());
                state.enrolled = Some(enrolled.clone());
            }
            (Some(_), Some(_)) => return None,
            (plan, None) => state.plan = plan.clone(),
            (None, Some(_)) => return None, // refused by `from_legacy`
        }
        Some(state)
    }
}

/// Why an older journal was not turned into version 1. Nothing was written in any case.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LegacyUpgradeError {
    /// This PC's TPM keys are not the keys the journal's plans name.
    KeysDiffer,
    /// The older build's request still waits for a person on a management device.
    StillWaiting,
    /// A key did not open, the issuer could not be read, or its answer does not fit the journal.
    Access(AccessError),
}

/// Turns an older journal into the version-1 state for the same device ID, TPM keys and enrollment.
///
/// `open_keys` opens this PC's existing host, owner and operation keys (it must never create one); every plan in the
/// journal must name exactly those keys. When the older build left a request open, or asked for a plan other than the
/// accepted one, the issuer is asked read-only (`refresh`, signed by the host key, with nothing saved) and the state
/// keeps what the issuer actually holds:
/// - the requested plan registered: that plan and its enrollment, which must be the journal's enrollment, if any;
/// - nothing waiting: the accepted plan and its enrollment, or the requested plan with no enrollment;
/// - still waiting, or any error: nothing.
///
/// The accepted plan, not a pending request's, is the base for a later OPS plan (`AccessPlan::with_ops`), so the
/// capabilities the issuer already granted are kept.
pub fn upgrade_legacy<S: Signer>(
    journal: &LegacyJournal,
    authority: &Authority,
    open_keys: impl FnOnce() -> Result<[S; 3], AccessError>,
    post: Post,
    now_ms: u64,
) -> Result<EnrollmentState, LegacyUpgradeError> {
    let Some(plan) = journal.plan.clone() else {
        // Only a device id: no key and no registration to keep.
        return Ok(EnrollmentState::new(journal.device_id.clone()));
    };
    let [host, owner, operation] = open_keys().map_err(LegacyUpgradeError::Access)?;
    let (host_key, biometric_key, operation_key) = (b64(&host.public_key()), b64(&owner.public_key()), b64(&operation.public_key()));
    if journal.plans().any(|p| p.host_key != host_key || p.biometric_key != biometric_key || p.operation_key != operation_key) {
        return Err(LegacyUpgradeError::KeysDiffer);
    }
    if let Some(state) = journal.settled() {
        return Ok(state);
    }
    // The journal's `prepared` is left out on purpose: `refresh` would then ask `status` for that plan id, and the
    // issuer keeps an approved request's record only ACCESS_PLAN_MS after approval (accessRegistry.ts `approve`), so a
    // long-approved request reads as `REQUEST_EXPIRED` = absent and the older accepted plan would be written. Without
    // it, `refresh` asks `recover-registration` for the plan itself, which reads the member's current policy and says
    // registered, still pending or absent (with the lost original attached when `in_flight` holds one).
    let mut probe = EnrollmentState {
        plan: Some(plan.clone()),
        prepared: None,
        in_flight: journal.in_flight.clone(),
        enrolled: journal.approved.as_ref().map(|(_, enrolled)| enrolled.clone()),
        ..EnrollmentState::new(journal.device_id.clone())
    };
    let progress = refresh(&mut probe, &mut |_: &EnrollmentState| Ok(()), authority, &host, post, now_ms).map_err(LegacyUpgradeError::Access)?;
    let mut state = EnrollmentState::new(journal.device_id.clone());
    match progress {
        Progress::Registered(enrolled) => {
            if journal.approved.as_ref().is_some_and(|(_, known)| known != &enrolled) {
                return Err(LegacyUpgradeError::Access(AccessError::WrongCommunity));
            }
            state.plan = Some(plan);
            state.enrolled = Some(enrolled);
        }
        Progress::NotRequested => match &journal.approved {
            Some((approved, enrolled)) => {
                state.plan = Some(approved.clone());
                state.enrolled = Some(enrolled.clone());
            }
            None => state.plan = Some(plan),
        },
        Progress::Waiting(_) => return Err(LegacyUpgradeError::StillWaiting),
    }
    Ok(state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::access::RESPONSE_DOMAIN;
    use p256::ecdsa::signature::Signer as _;
    use p256::ecdsa::{Signature, SigningKey};

    pub(crate) struct Key(pub SigningKey);
    impl Key {
        pub fn seed(seed: &str) -> Self {
            Key(SigningKey::from_slice(&crate::sha256(seed.as_bytes())).unwrap())
        }
    }
    impl Signer for Key {
        fn public_key(&self) -> [u8; 65] {
            self.0.verifying_key().to_encoded_point(false).as_bytes().try_into().unwrap()
        }
        fn sign(&self, m: &[u8]) -> Result<[u8; 64], AccessError> {
            let s: Signature = self.0.sign(m);
            Ok(s.to_bytes().into())
        }
    }

    const PROFILE: &str = "51c574e8-2109-4065-92e0-66523c206fe8";
    const DEVICE: &str = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const COMMUNITY: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const ORIGIN: &str = "https://agentstoz-screen-community.agentstoz-screen-community.workers.dev";

    fn issuer() -> Key {
        Key::seed("test issuer")
    }
    fn authority() -> Authority {
        Authority::new(ORIGIN, &b64(&issuer().public_key()), PROFILE).unwrap()
    }
    /// `accessSigned`: sign `[2, kind, id, at, payload]` under the response domain.
    fn signed(kind: &str, request_id: &str, at: u64, payload: Value) -> Envelope {
        let bytes = serde_json::to_vec(&json!([2, kind, request_id, at, payload])).unwrap();
        let signature = issuer().sign(&[RESPONSE_DOMAIN, &bytes].concat()).unwrap();
        Envelope { payload: b64(&bytes), signature: b64(&signature) }
    }
    fn keys() -> (Key, Key, Key) {
        (Key::seed("win host"), Key::seed("win owner"), Key::seed("win operation"))
    }
    fn plan() -> AccessPlan {
        let (h, o, p) = keys();
        AccessPlan::desktop(PROFILE, DEVICE, "2호", &h.public_key(), &o.public_key(), &p.public_key(), VIEWER_CAPABILITIES).unwrap()
    }
    fn credential(plan: &AccessPlan, now: u64) -> Value {
        let (control_key, agent_device_id) = plan.component_values();
        json!({"version":1,"communityId":COMMUNITY,"profileId":PROFILE,"enrollmentId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","deviceId":DEVICE,
            "deviceKind":"desktop","name":plan.name,"hostPublicKey":plan.host_key,"publicKey":plan.operation_key,"biometricPublicKey":plan.biometric_key,
            "controlKey":control_key,"agentDeviceId":agent_device_id,"capabilities":plan.capabilities,"revision":1,"keyEpoch":1,"issuedAt":now,"expiresAt":now+90_000})
    }
    fn args(envelope: &Envelope) -> Value {
        let bytes = crate::value::unb64(&envelope.payload, 32_000).unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    #[test]
    fn newer_journals_only_use_the_existing_approved_viewer_plan() {
        let approved = plan();
        let (host, owner, operation) = keys();
        let upgrade = AccessPlan::desktop(
            PROFILE, DEVICE, "2호", &host.public_key(), &owner.public_key(), &operation.public_key(),
            &["screen.view", "screen.receive.view"],
        ).unwrap();
        let enrolled = Enrolled {
            enrollment_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb".into(),
            community_id: COMMUNITY.into(),
        };
        let mut saved = json!({
            "version": 2, "deviceId": DEVICE, "plan": upgrade.to_value(),
            "approvedPlan": approved.to_value(), "prepared": null, "inFlight": null,
            "enrolled": {"enrollmentId": enrolled.enrollment_id, "communityId": enrolled.community_id},
        });
        for version in 2..=4 {
            saved["version"] = json!(version);
            if version == 3 { saved["approvalReceipt"] = Value::Null; }
            if version == 4 { saved["controlPreparation"] = Value::Null; }
            let snapshot = EnrollmentState::approved_viewer_snapshot(&saved, PROFILE).unwrap();
            assert_eq!(snapshot.plan.as_ref(), Some(&approved));
            assert_eq!(snapshot.enrolled.as_ref(), Some(&enrolled));
            assert!(EnrollmentState::from_value(&saved).is_err());
        }
        assert!(EnrollmentState::approved_viewer_snapshot(&saved, COMMUNITY).is_err());
        let mut different_device = saved.clone();
        different_device["deviceId"] = json!(COMMUNITY);
        assert!(EnrollmentState::approved_viewer_snapshot(&different_device, PROFILE).is_err());
        let mut not_approved = saved.clone();
        not_approved["approvedPlan"] = Value::Null;
        assert!(EnrollmentState::approved_viewer_snapshot(&not_approved, PROFILE).is_err());
        let mut receiver = saved.clone();
        receiver["approvedPlan"]["capabilities"] = json!(["screen.receive.view"]);
        assert!(EnrollmentState::approved_viewer_snapshot(&receiver, PROFILE).is_err());
        let mut missing_enrollment = saved.clone();
        missing_enrollment["enrolled"] = Value::Null;
        assert!(EnrollmentState::approved_viewer_snapshot(&missing_enrollment, PROFILE).is_err());
        saved["version"] = json!(5);
        assert!(EnrollmentState::approved_viewer_snapshot(&saved, PROFILE).is_err());
    }

    #[test]
    fn the_plan_and_its_digest_follow_access_plan_bytes() {
        let p = plan();
        assert_eq!(p.capabilities, ["screen.view", "screen.control", "screen.desktop-trust"]);
        let value = p.to_value();
        assert_eq!(AccessPlan::from_value(&value).unwrap(), p);
        assert!(value.get("authenticationPolicy").is_none(), "a version-1 plan carries no policy");
        // JSON.stringify of the field list, then SHA-256 in hex.
        let text = format!(
            "[1,\"{PROFILE}\",\"{DEVICE}\",\"2호\",\"desktop\",\"{}\",\"{}\",\"{}\",null,null,[\"screen.view\",\"screen.control\",\"screen.desktop-trust\"]]",
            p.host_key, p.biometric_key, p.operation_key
        );
        let expected: String = crate::sha256(text.as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(p.digest(), expected);
        let (h, _, op) = keys();
        assert!(AccessPlan::desktop(PROFILE, DEVICE, "2호", &h.public_key(), &h.public_key(), &op.public_key(), VIEWER_CAPABILITIES).is_err(), "keys must differ");
        assert!(AccessPlan::desktop(PROFILE, DEVICE, " 2호", &h.public_key(), &keys().1.public_key(), &op.public_key(), VIEWER_CAPABILITIES).is_err());
        assert!(AccessPlan::desktop(PROFILE, DEVICE, "2호", &h.public_key(), &keys().1.public_key(), &op.public_key(), &["screen.view", "teams.run"]).is_err());
        let mut reordered = value.clone();
        reordered["capabilities"] = json!(["screen.control", "screen.view", "screen.desktop-trust"]);
        assert!(AccessPlan::from_value(&reordered).is_err());
    }

    fn component_plan_value() -> Value {
        let mut value = plan().to_value();
        value["controlKey"] = json!(b64(&Key::seed("OPS TPM public key").public_key()));
        value["agentDeviceId"] = json!("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");
        value["capabilities"] = json!(["screen.view", "screen.control", "agent.communicate", "computer-use.agent-settings", "screen.desktop-trust"]);
        value
    }

    #[test]
    fn registration_comparison_code_requires_the_current_exact_plan() {
        // Same golden used by CommunityEnrollmentConfirmationTests.swift on the managing Mac.
        let digest = format!("012345abcdef{}", "0".repeat(52));
        assert_eq!(format_registration_code(&digest).as_deref(), Some("0123 45AB CDEF"));
        assert_eq!(format_registration_code(&digest[..12]), None);
        assert_eq!(format_registration_code(&digest.to_ascii_uppercase()), None);

        let ops = AccessPlan::from_value(&component_plan_value()).unwrap();
        let prepared = Prepared {
            plan_id: DEVICE.into(), community_id: COMMUNITY.into(), digest: ops.digest(), expires_at: 20,
        };
        assert_eq!(prepared.registration_code(&ops, 19), format_registration_code(&ops.digest()));
        assert_eq!(prepared.registration_code(&ops, 20), None);
        assert_eq!(prepared.registration_code(&plan(), 19), None);
    }

    #[test]
    fn ops_upgrade_keeps_viewer_identity_while_the_owner_reviews_one_request() {
        let viewer = plan();
        let key = b64(&Key::seed("OPS component").public_key());
        let agent_device = crate::value::new_id();
        let ops = viewer.clone().with_ops(&key, &agent_device).unwrap();
        assert_eq!(
            ops.capabilities,
            ["screen.view", "screen.control", "agent.communicate", "teams.run",
                "computer-use.agent-settings", "screen.desktop-trust"]
        );
        assert_eq!(ops.device_id, viewer.device_id);
        assert_eq!(ops.host_key, viewer.host_key);
        assert_eq!(ops.biometric_key, viewer.biometric_key);
        assert_eq!(ops.operation_key, viewer.operation_key);
        assert_eq!(ops.clone().with_ops(&key, &agent_device).unwrap(), ops);
        assert_eq!(ops.clone().with_ops(&key, &crate::value::new_id()), Err(AccessError::WrongCommunity));

        let a = authority();
        let (host, _, _) = keys();
        let now = crate::net::now_ms();
        let viewer_enrollment = Enrolled {
            enrollment_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb".into(),
            community_id: COMMUNITY.into(),
        };
        let mut state = EnrollmentState {
            plan: Some(viewer),
            enrolled: Some(viewer_enrollment.clone()),
            ..EnrollmentState::new(DEVICE.into())
        };
        let mut save = |_: &EnrollmentState| Ok(());
        let send = |envelope: &Envelope, rid: &str| {
            let fields = args(envelope);
            assert_eq!(fields[1], "prepare");
            assert_eq!(fields[6][0], ops.to_value());
            let receipt = json!({
                "planId":rid,"communityId":COMMUNITY,"digest":ops.digest(),"expiresAt":now+600_000
            });
            Reply::verify(&signed("prepared", rid, now, receipt), &a, Some(rid), now)
        };
        assert!(matches!(request(&mut state, &mut save, &a, &host, ops.clone(), &send, now), Ok(Progress::Waiting(_))));
        let mut state = EnrollmentState::from_value(&state.to_value()).unwrap();
        assert_eq!(state.enrolled, Some(viewer_enrollment.clone()));
        assert!(!state.ops_approval_recorded());
        let status = |envelope: &Envelope, rid: &str| {
            assert_eq!(args(envelope)[1], "status");
            Reply::verify(&signed("authorization", rid, now, credential(&ops, now)), &a, Some(rid), now)
        };
        assert_eq!(refresh(&mut state, &mut save, &a, &host, &status, now), Ok(Progress::Registered(viewer_enrollment)));
        assert!(state.current_component_grant(&a, now).unwrap().is_some());
    }

    #[test]
    fn an_ops_plan_requires_a_distinct_control_key_and_an_agent_device() {
        let value = component_plan_value();
        let plan = AccessPlan::from_value(&value).unwrap();
        assert_eq!(plan.to_value(), value);
        for (field, replacement) in [
            ("controlKey", Value::Null),
            ("controlKey", value["hostKey"].clone()),
            ("agentDeviceId", Value::Null),
            ("agentDeviceId", json!("not-a-device-id")),
        ] {
            let mut invalid = value.clone();
            invalid[field] = replacement;
            assert_eq!(AccessPlan::from_value(&invalid), Err(AccessError::Malformed));
        }
        let mut different_agent = value;
        different_agent["agentDeviceId"] = json!("ffffffff-ffff-4fff-8fff-ffffffffffff");
        assert_ne!(AccessPlan::from_value(&different_agent).unwrap().digest(), plan.digest());
    }

    #[test]
    fn existing_windows_registration_recovers_only_its_exact_issuer_approved_ops_plan() {
        let plan = AccessPlan::from_value(&component_plan_value()).unwrap();
        let a = authority();
        let (host, _, _) = keys();
        let now = crate::net::now_ms();
        let initial = EnrollmentState {
            plan: Some(plan.clone()),
            ..EnrollmentState::new(DEVICE.into())
        };
        let mut state = EnrollmentState::from_value(&initial.to_value()).unwrap();
        let mut save = |_: &EnrollmentState| Ok(());
        for (field, replacement) in [
            ("controlKey", json!(b64(&Key::seed("different TPM public key").public_key()))),
            ("agentDeviceId", json!("ffffffff-ffff-4fff-8fff-ffffffffffff")),
        ] {
            let other = |_: &Envelope, rid: &str| {
                let mut c = credential(&plan, now);
                c[field] = replacement.clone();
                Reply::verify(&signed("authorization", rid, now, c), &a, Some(rid), now)
            };
            assert_eq!(refresh(&mut state, &mut save, &a, &host, &other, now), Err(AccessError::WrongCommunity));
            assert_eq!(state, initial);
        }
        let approved = |envelope: &Envelope, rid: &str| {
            let fields = args(envelope);
            assert_eq!(fields[1], "recover-registration");
            assert_eq!(fields[6][0], plan.to_value());
            Reply::verify(&signed("authorization", rid, now, credential(&plan, now)), &a, Some(rid), now)
        };
        assert!(matches!(refresh(&mut state, &mut save, &a, &host, &approved, now), Ok(Progress::Registered(_))));
        assert_eq!(EnrollmentState::from_value(&state.to_value()).unwrap(), state);
    }

    #[test]
    fn expired_ops_request_receipt_recovers_the_approved_registration() {
        let plan = AccessPlan::from_value(&component_plan_value()).unwrap();
        let issuer = authority();
        let (host, _, _) = keys();
        let now = crate::net::now_ms();
        let prepared = Prepared {
            plan_id: ENROLLMENT.into(),
            community_id: COMMUNITY.into(),
            digest: plan.digest(),
            expires_at: now - 1,
        };
        let initial = EnrollmentState {
            plan: Some(plan.clone()),
            prepared: Some(prepared),
            ..EnrollmentState::new(DEVICE.into())
        };
        let mut state = initial.clone();
        let calls = std::cell::RefCell::new(Vec::new());
        let post = |envelope: &Envelope, rid: &str| {
            let fields = args(envelope);
            let operation = fields[1].as_str().unwrap();
            calls.borrow_mut().push(operation.to_owned());
            match operation {
                "status" => {
                    assert_eq!(fields[6], json!([ENROLLMENT]));
                    Err(AccessError::Service("REQUEST_EXPIRED".into()))
                }
                "recover-registration" => {
                    assert_eq!(fields[6], json!([plan.to_value()]));
                    Reply::verify(&signed("authorization", rid, now, credential(&plan, now)), &issuer, Some(rid), now)
                }
                _ => panic!("unexpected registration operation {operation}"),
            }
        };
        let saved = std::cell::RefCell::new(Vec::new());
        let mut save = |updated: &EnrollmentState| {
            saved.borrow_mut().push(updated.clone());
            Ok(())
        };

        assert!(matches!(refresh(&mut state, &mut save, &issuer, &host, &post, now), Ok(Progress::Registered(_))));
        assert_eq!(*calls.borrow(), ["status", "recover-registration"]);
        assert_eq!(*saved.borrow(), [state.clone()]);
        assert!(state.current_component_grant(&issuer, now).unwrap().is_some());
        assert!(state.prepared.is_none());

        let mut retried = initial.clone();
        calls.borrow_mut().clear();
        assert!(matches!(
            request(&mut retried, &mut save, &issuer, &host, plan.clone(), &post, now),
            Ok(Progress::Registered(_))
        ));
        assert_eq!(*calls.borrow(), ["status", "recover-registration"]);
        assert_eq!(retried.plan, state.plan);
        assert_eq!(retried.enrolled, state.enrolled);
        assert!(retried.prepared.is_none());
        assert!(retried.current_component_grant(&issuer, now).unwrap().is_some());

        let unavailable = |envelope: &Envelope, _: &str| {
            let fields = args(envelope);
            let code = match fields[1].as_str().unwrap() {
                "status" => "REQUEST_EXPIRED",
                "recover-registration" => "UNAVAILABLE",
                operation => panic!("unexpected registration operation {operation}"),
            };
            Err(AccessError::Service(code.into()))
        };
        let mut state = initial.clone();
        assert_eq!(refresh(&mut state, &mut save, &issuer, &host, &unavailable, now), Err(AccessError::Service("UNAVAILABLE".into())));
        assert_eq!(state, initial);
        assert_eq!(
            request(&mut state, &mut save, &issuer, &host, plan, &unavailable, now),
            Err(AccessError::Service("UNAVAILABLE".into()))
        );
        assert_eq!(state, initial);
        assert_eq!(saved.borrow().len(), 2);
    }

    #[test]
    fn persisted_ops_grant_must_be_current_and_refreshes_without_resending() {
        let plan = AccessPlan::from_value(&component_plan_value()).unwrap();
        let a = authority();
        let (host, _, _) = keys();
        let now = crate::net::now_ms();
        let mut state = EnrollmentState {
            plan: Some(plan.clone()),
            ..EnrollmentState::new(DEVICE.into())
        };
        let mut save = |_: &EnrollmentState| Ok(());
        let approved = |at| {
            let plan = &plan;
            let authority = &a;
            move |envelope: &Envelope, rid: &str| {
                assert_eq!(args(envelope)[1], "recover-registration");
                Reply::verify(&signed("authorization", rid, at, credential(plan, at)), authority, Some(rid), at)
            }
        };
        refresh(&mut state, &mut save, &a, &host, &approved(now), now).unwrap();
        let stored = state.to_value();
        let mut state = EnrollmentState::from_value(&stored).unwrap();
        let grant = state.current_component_grant(&a, now).unwrap().unwrap();
        assert_eq!(grant.to_value(), stored["componentGrant"]);

        let mut altered = stored.clone();
        altered["componentGrant"]["signature"] = json!(b64(&[0u8; 64]));
        assert_eq!(
            EnrollmentState::from_value(&altered).unwrap().current_component_grant(&a, now),
            Err(AccessError::InvalidSignature)
        );
        let mut misbound = stored;
        misbound["enrolled"]["communityId"] = json!("ffffffff-ffff-4fff-8fff-ffffffffffff");
        assert_eq!(
            EnrollmentState::from_value(&misbound).unwrap().current_component_grant(&a, now),
            Err(AccessError::WrongCommunity)
        );

        let later = now + 91_000;
        assert_eq!(state.current_component_grant(&a, later), Err(AccessError::Expired));
        assert!(matches!(
            request(&mut state, &mut save, &a, &host, plan.clone(), &approved(later), later),
            Ok(Progress::Registered(_))
        ));
        assert!(state.current_component_grant(&a, later).unwrap().is_some());
    }

    #[test]
    fn a_request_is_journaled_before_it_leaves_and_never_resent() {
        let (host, _, _) = keys();
        let a = authority();
        let now = crate::net::now_ms();
        let mut state = EnrollmentState::new(DEVICE.into());
        let saved = std::cell::RefCell::new(Vec::<EnrollmentState>::new());
        let sent = std::cell::RefCell::new(Vec::<Value>::new());
        // The first prepare's answer is lost.
        let lost = |e: &Envelope, _: &str| {
            sent.borrow_mut().push(args(e));
            Err(AccessError::Service("UNAVAILABLE".into()))
        };
        let mut save = |s: &EnrollmentState| {
            saved.borrow_mut().push(s.clone());
            Ok(())
        };
        assert_eq!(request(&mut state, &mut save, &a, &host, plan(), &lost, now).unwrap_err(), AccessError::Service("UNAVAILABLE".into()));
        assert!(state.in_flight.is_some(), "the unknown prepare stays journaled");
        assert_eq!(saved.borrow()[0].in_flight, state.in_flight, "saved before it was sent");
        let original = state.in_flight.clone().unwrap();

        // The next press reads it back with the original attached; the issuer says it waits.
        let pending = |e: &Envelope, rid: &str| {
            let v = args(e);
            sent.borrow_mut().push(v.clone());
            assert_eq!(v[1], "recover-registration");
            assert_eq!(v[6][1], original.to_value());
            let p = plan();
            Reply::verify(&signed("prepared", rid, now, json!({"planId":"dddddddd-dddd-4ddd-8ddd-dddddddddddd","communityId":COMMUNITY,"digest":p.digest(),"expiresAt":now+600_000})), &a, Some(rid), now)
        };
        let progress = request(&mut state, &mut save, &a, &host, plan(), &pending, now).unwrap();
        assert!(matches!(progress, Progress::Waiting(_)));
        assert!(state.in_flight.is_none());
        assert_eq!(sent.borrow().iter().filter(|v| v[1] == "prepare").count(), 1, "one prepare in all");

        // Approved later: the status poll installs the enrollment.
        let approved = |e: &Envelope, rid: &str| {
            assert_eq!(args(e)[1], "status");
            Reply::verify(&signed("authorization", rid, now, credential(&plan(), now)), &a, Some(rid), now)
        };
        let progress = refresh(&mut state, &mut save, &a, &host, &approved, now).unwrap();
        assert_eq!(progress, Progress::Registered(Enrolled { enrollment_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb".into(), community_id: COMMUNITY.into() }));
        assert_eq!(EnrollmentState::from_value(&state.to_value()).unwrap(), state);
    }

    #[test]
    fn a_signed_refusal_clears_the_journal_and_a_wrong_credential_is_refused() {
        let (host, _, _) = keys();
        let a = authority();
        let now = crate::net::now_ms();
        let mut state = EnrollmentState::new(DEVICE.into());
        let mut save = |_: &EnrollmentState| Ok(());
        let refused = |_: &Envelope, _: &str| Err(AccessError::Service("RATE_LIMITED".into()));
        assert!(request(&mut state, &mut save, &a, &host, plan(), &refused, now).is_err());
        assert!(state.in_flight.is_none());
        // An authorization for a plan with other capabilities is not this registration.
        state.prepared = Some(Prepared { plan_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd".into(), community_id: COMMUNITY.into(), digest: plan().digest(), expires_at: now + 1000 });
        let other = |_: &Envelope, rid: &str| {
            let mut c = credential(&plan(), now);
            c["capabilities"] = json!(["screen.view"]);
            Reply::verify(&signed("authorization", rid, now, c), &a, Some(rid), now)
        };
        assert_eq!(refresh(&mut state, &mut save, &a, &host, &other, now).unwrap_err(), AccessError::WrongCommunity);
        // An expired request reads as nothing waiting.
        let expired = |_: &Envelope, _: &str| Err(AccessError::Service("REQUEST_EXPIRED".into()));
        assert_eq!(refresh(&mut state, &mut save, &a, &host, &expired, now).unwrap(), Progress::NotRequested);
        assert!(state.prepared.is_none());
        // Another device's host key cannot ask for this plan.
        assert_eq!(request(&mut state, &mut save, &a, &keys().2, plan(), &refused, now).unwrap_err(), AccessError::WrongCommunity);
    }

    #[test]
    fn absence_is_proven_only_for_this_plan() {
        let a = authority();
        let now = crate::net::now_ms();
        let p = plan();
        let absent = |digest: &str| {
            let rid = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
            Reply::verify(&signed("registration-absent", rid, now, json!({"communityId":COMMUNITY,"profileId":PROFILE,"deviceId":DEVICE,"planDigest":digest,
                "originalRequestId":null,"originalRequestHash":null,"originalIssuedAt":null})), &a, Some(rid), now).unwrap()
        };
        assert_eq!(lookup(&absent(&p.digest()), &a, &p, now).unwrap(), Lookup::Absent);
        assert_eq!(lookup(&absent(&"0".repeat(64)), &a, &p, now).unwrap_err(), AccessError::WrongCommunity);
    }

    // MARK: Older journals (synthetic values in the 2026-11-12 build's exact shapes)

    const ENROLLMENT: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const OTHER: &str = "ffffffff-ffff-4fff-8fff-ffffffffffff";

    fn enrollment() -> Enrolled {
        Enrolled { enrollment_id: ENROLLMENT.into(), community_id: COMMUNITY.into() }
    }
    /// What the older build asked for (its `SCREEN_CAPABILITIES`), with this PC's three keys.
    fn screen_plan() -> AccessPlan {
        let (h, o, p) = keys();
        AccessPlan::desktop(PROFILE, DEVICE, "2호", &h.public_key(), &o.public_key(), &p.public_key(),
            &["screen.view", "screen.control", "screen.receive.view", "screen.receive.control", "screen.desktop-trust"]).unwrap()
    }
    /// A journal with exactly the older build's fields for `version`, the optional ones null.
    fn legacy(version: u64, plan: Option<&AccessPlan>, approved: Option<&AccessPlan>, enrolled: Option<&Enrolled>) -> Value {
        let mut value = json!({
            "version": version, "deviceId": DEVICE,
            "plan": plan.map(AccessPlan::to_value), "approvedPlan": approved.map(AccessPlan::to_value),
            "prepared": null, "inFlight": null,
            "enrolled": enrolled.map(|e| json!({"enrollmentId": e.enrollment_id, "communityId": e.community_id})),
        });
        if version >= 3 {
            value["approvalReceipt"] = Value::Null;
        }
        if version >= 4 {
            value["controlPreparation"] = Value::Null;
        }
        value
    }
    fn this_pc() -> Result<[Key; 3], AccessError> {
        let (h, o, p) = keys();
        Ok([h, o, p])
    }
    fn no_issuer(_: &Envelope, _: &str) -> Result<Reply, AccessError> {
        panic!("a settled journal is upgraded without asking the issuer")
    }

    #[test]
    fn older_journals_become_version_1_for_the_same_registration() {
        let a = authority();
        let approved = screen_plan();
        let receipt_id = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
        for version in 2..=4 {
            let mut saved = legacy(version, Some(&approved), Some(&approved), Some(&enrollment()));
            if version >= 3 {
                saved["approvalReceipt"] = json!({"requestId": receipt_id, "envelope": signed("authorization", receipt_id, 1, credential(&approved, 1)).to_value()});
            }
            if version >= 4 {
                saved["controlPreparation"] = json!({"origin": ORIGIN, "issuerPublicKey": b64(&issuer().public_key()), "profileId": PROFILE,
                    "deviceId": DEVICE, "agentDeviceId": "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", "publicKey": null});
            }
            // The read-only snapshot still reads it, and version 1 stays the only native format.
            assert_eq!(EnrollmentState::approved_viewer_snapshot(&saved, PROFILE).unwrap().plan, Some(approved.clone()));
            assert!(EnrollmentState::from_value(&saved).is_err());

            let journal = EnrollmentState::from_legacy(&saved, PROFILE).unwrap();
            assert_eq!(journal.version(), version);
            let state = upgrade_legacy(&journal, &a, this_pc, &no_issuer, crate::net::now_ms()).unwrap();
            assert_eq!(state.device_id, DEVICE, "the same device id");
            assert_eq!(state.plan.as_ref(), Some(&approved), "the same keys and the capabilities the issuer accepted");
            assert_eq!(state.enrolled, Some(enrollment()), "the same enrollment");
            assert!(state.prepared.is_none() && state.in_flight.is_none() && !state.ops_approval_recorded());

            let written: Value = serde_json::from_slice(&state.journal_bytes().unwrap()).unwrap();
            let mut fields: Vec<&str> = written.as_object().unwrap().keys().map(String::as_str).collect();
            fields.sort_unstable();
            assert_eq!(fields, ["deviceId", "enrolled", "inFlight", "plan", "prepared", "version"], "no receipt, preparation or grant");
            assert_eq!(written["version"], 1);
            assert_eq!(written["deviceId"], DEVICE);
            assert_eq!(written["plan"], approved.to_value());
            assert_eq!(written["enrolled"], saved["enrolled"]);
            assert_eq!(EnrollmentState::from_value(&written).unwrap(), state);
        }
    }

    #[test]
    fn an_upgraded_journal_asks_for_ops_with_the_same_identity_and_accepted_capabilities() {
        let a = authority();
        let (host, _, _) = keys();
        let now = crate::net::now_ms();
        let approved = screen_plan();
        let journal = EnrollmentState::from_legacy(&legacy(4, Some(&approved), Some(&approved), Some(&enrollment())), PROFILE).unwrap();
        let mut state = upgrade_legacy(&journal, &a, this_pc, &no_issuer, now).unwrap();
        let ops = state.plan.clone().unwrap()
            .with_ops(&b64(&Key::seed("OPS component").public_key()), "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee").unwrap();
        assert_eq!(ops.capabilities, ["screen.view", "screen.control", "screen.receive.view", "screen.receive.control",
            "agent.communicate", "teams.run", "computer-use.agent-settings", "screen.desktop-trust"]);
        let sent = std::cell::RefCell::new(Vec::<Value>::new());
        let send = |envelope: &Envelope, rid: &str| {
            sent.borrow_mut().push(args(envelope));
            let receipt = json!({"planId": rid, "communityId": COMMUNITY, "digest": ops.digest(), "expiresAt": now + 600_000});
            Reply::verify(&signed("prepared", rid, now, receipt), &a, Some(rid), now)
        };
        let mut save = |_: &EnrollmentState| Ok(());
        assert!(matches!(request(&mut state, &mut save, &a, &host, ops.clone(), &send, now), Ok(Progress::Waiting(_))));
        let sent = sent.borrow();
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0][1], "prepare");
        let asked = AccessPlan::from_value(&sent[0][6][0]).unwrap();
        assert_eq!(asked, ops);
        assert_eq!(
            (asked.device_id.as_str(), &asked.host_key, &asked.biometric_key, &asked.operation_key),
            (DEVICE, &approved.host_key, &approved.biometric_key, &approved.operation_key)
        );
        assert_eq!(state.enrolled, Some(enrollment()), "the viewer enrollment stays while the OPS request waits");
    }

    #[test]
    fn an_older_journal_without_an_approval_keeps_its_plan_or_only_its_device_id() {
        let a = authority();
        let now = crate::net::now_ms();
        let journal = EnrollmentState::from_legacy(&legacy(4, Some(&screen_plan()), None, None), PROFILE).unwrap();
        let state = upgrade_legacy(&journal, &a, this_pc, &no_issuer, now).unwrap();
        assert_eq!((state.plan, state.enrolled), (Some(screen_plan()), None));

        let journal = EnrollmentState::from_legacy(&legacy(3, None, None, None), PROFILE).unwrap();
        let no_keys = || -> Result<[Key; 3], AccessError> { panic!("no plan names a key, so none is opened") };
        assert_eq!(upgrade_legacy(&journal, &a, no_keys, &no_issuer, now).unwrap(), EnrollmentState::new(DEVICE.into()));
    }

    #[test]
    fn an_older_journal_that_breaks_its_own_rules_is_refused() {
        let approved = screen_plan();
        let good = legacy(4, Some(&approved), Some(&approved), Some(&enrollment()));
        assert!(EnrollmentState::from_legacy(&good, PROFILE).is_ok());
        assert_eq!(EnrollmentState::from_legacy(&good, COMMUNITY), Err(AccessError::WrongCommunity), "another community");
        let refused = |value: Value, why: &str| assert!(EnrollmentState::from_legacy(&value, PROFILE).is_err(), "{why}");

        let mut other_device = good.clone();
        other_device["deviceId"] = json!(OTHER);
        refused(other_device, "plans for another device id");
        let mut enrolled_only = good.clone();
        enrolled_only["approvedPlan"] = Value::Null;
        refused(enrolled_only, "an enrollment without its approved plan");
        let mut approved_only = good.clone();
        approved_only["enrolled"] = Value::Null;
        refused(approved_only, "an approved plan without its enrollment");
        let mut control_key = good.clone();
        control_key["plan"] = component_plan_value();
        refused(control_key, "a plan with a control key");
        let (h, o, _) = keys();
        let mut drifted = good.clone();
        drifted["plan"] = AccessPlan::desktop(PROFILE, DEVICE, "2호", &h.public_key(), &o.public_key(),
            &Key::seed("another operation").public_key(), VIEWER_CAPABILITIES).unwrap().to_value();
        refused(drifted, "a requested plan with other keys than the accepted one");
        let mut extra = good.clone();
        extra["componentGrant"] = Value::Null;
        refused(extra, "a field the version does not have");
        let mut missing = good.clone();
        missing.as_object_mut().unwrap().remove("controlPreparation");
        refused(missing, "a version-4 journal without its field");
        for version in [0, 1, 5] {
            let mut other = good.clone();
            other["version"] = json!(version);
            refused(other, "only versions 2–4");
        }
        refused(EnrollmentState::new(DEVICE.into()).to_value(), "version 1 is read by from_value only");
        let mut receipt = legacy(3, Some(&approved), None, None);
        receipt["approvalReceipt"] = json!({"requestId": ENROLLMENT, "envelope": {"payload": "x", "signature": "y"}});
        refused(receipt, "a receipt without an approved plan");
        let mut waiting = legacy(4, None, None, None);
        waiting["prepared"] = json!({"planId": ENROLLMENT, "communityId": COMMUNITY, "digest": approved.digest(), "expiresAt": 1});
        refused(waiting, "a waiting request without its plan");
        let mut preparation = good.clone();
        preparation["controlPreparation"] = json!({"origin": ORIGIN, "issuerPublicKey": b64(&issuer().public_key()), "profileId": PROFILE,
            "deviceId": OTHER, "agentDeviceId": "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", "publicKey": null});
        refused(preparation, "a Control preparation for another device");
    }

    #[test]
    fn an_older_journal_is_upgraded_only_with_this_pcs_existing_keys() {
        let a = authority();
        let now = crate::net::now_ms();
        let journal = EnrollmentState::from_legacy(&legacy(4, Some(&screen_plan()), Some(&screen_plan()), Some(&enrollment())), PROFILE).unwrap();
        let other = || -> Result<[Key; 3], AccessError> { Ok([Key::seed("another host"), Key::seed("win owner"), Key::seed("win operation")]) };
        assert_eq!(upgrade_legacy(&journal, &a, other, &no_issuer, now), Err(LegacyUpgradeError::KeysDiffer));
        let absent = || -> Result<[Key; 3], AccessError> { Err(AccessError::Signer("KEY_NOT_FOUND".into())) };
        assert_eq!(
            upgrade_legacy(&journal, &a, absent, &no_issuer, now),
            Err(LegacyUpgradeError::Access(AccessError::Signer("KEY_NOT_FOUND".into())))
        );
    }

    #[test]
    fn an_open_older_request_is_settled_by_a_read_only_lookup_before_anything_is_written() {
        let a = authority();
        let (host, _, _) = keys();
        let now = crate::net::now_ms();
        let (accepted, upgrade) = (plan(), screen_plan());
        let original_at = now - 3_600_000;
        let original = prepare_request(&upgrade, original_at).unwrap();
        let (original_id, original) = (original.id.clone(), original.signed(&host).unwrap());
        let mut lost = legacy(4, Some(&upgrade), Some(&accepted), Some(&enrollment()));
        lost["inFlight"] = original.to_value();
        let lost = EnrollmentState::from_legacy(&lost, PROFILE).unwrap();
        let read_only = |envelope: &Envelope| {
            let fields = args(envelope);
            assert_ne!(fields[1], "prepare", "nothing is asked again");
            assert_eq!(fields[6][0], upgrade.to_value());
            fields
        };

        // The issuer holds the requested plan: it is kept, with the same enrollment.
        let registered = |envelope: &Envelope, rid: &str| {
            let fields = read_only(envelope);
            assert_eq!((&fields[1], &fields[6][1]), (&json!("recover-registration"), &original.to_value()));
            Reply::verify(&signed("authorization", rid, now, credential(&upgrade, now)), &a, Some(rid), now)
        };
        let state = upgrade_legacy(&lost, &a, this_pc, &registered, now).unwrap();
        assert_eq!((state.plan.as_ref(), state.enrolled.as_ref()), (Some(&upgrade), Some(&enrollment())));
        assert!(state.in_flight.is_none() && state.prepared.is_none());
        assert_eq!(EnrollmentState::from_value(&serde_json::from_slice(&state.journal_bytes().unwrap()).unwrap()).unwrap(), state);

        // The issuer holds nothing for it: the accepted plan and its enrollment.
        let absent = |envelope: &Envelope, rid: &str| {
            read_only(envelope);
            Reply::verify(&signed("registration-absent", rid, now, json!({"communityId": COMMUNITY, "profileId": PROFILE, "deviceId": DEVICE,
                "planDigest": upgrade.digest(), "originalRequestId": original_id, "originalRequestHash": "0".repeat(64), "originalIssuedAt": original_at})), &a, Some(rid), now)
        };
        let state = upgrade_legacy(&lost, &a, this_pc, &absent, now).unwrap();
        assert_eq!((state.plan.as_ref(), state.enrolled.as_ref()), (Some(&accepted), Some(&enrollment())));

        // Another enrollment, or no answer: nothing.
        let other = |envelope: &Envelope, rid: &str| {
            read_only(envelope);
            let mut c = credential(&upgrade, now);
            c["enrollmentId"] = json!(OTHER);
            Reply::verify(&signed("authorization", rid, now, c), &a, Some(rid), now)
        };
        assert_eq!(upgrade_legacy(&lost, &a, this_pc, &other, now), Err(LegacyUpgradeError::Access(AccessError::WrongCommunity)));
        let offline = |envelope: &Envelope, _: &str| {
            read_only(envelope);
            Err(AccessError::Service("UNAVAILABLE".into()))
        };
        assert_eq!(upgrade_legacy(&lost, &a, this_pc, &offline, now), Err(LegacyUpgradeError::Access(AccessError::Service("UNAVAILABLE".into()))));

        // A request the older build saw as waiting (`prepared`) is looked up by its plan, never by `status` for its
        // plan id: the issuer drops an approved request's record ACCESS_PLAN_MS after approval, so `status` would call a
        // long-approved request expired. Still waiting: nothing; registered: the requested plan; absent: the accepted one.
        let mut waiting = legacy(2, Some(&upgrade), Some(&accepted), Some(&enrollment()));
        waiting["prepared"] = json!({"planId": ENROLLMENT, "communityId": COMMUNITY, "digest": upgrade.digest(), "expiresAt": original_at + 600_000});
        let waiting = EnrollmentState::from_legacy(&waiting, PROFILE).unwrap();
        // What `status` would say once the approved request's record is gone; `recover-registration` reads the member.
        let by_plan = |envelope: &Envelope, rid: &str, answer: &dyn Fn(&str) -> Result<Reply, AccessError>| {
            let fields = args(envelope);
            if fields[1] == "status" {
                return Err(AccessError::Service("REQUEST_EXPIRED".into()));
            }
            assert_eq!((&fields[1], fields[6].as_array().unwrap().len()), (&json!("recover-registration"), 1), "no original to attach");
            assert_eq!(fields[6][0], upgrade.to_value());
            answer(rid)
        };
        let pending = |envelope: &Envelope, rid: &str| by_plan(envelope, rid, &|rid| {
            Reply::verify(&signed("prepared", rid, now, json!({"planId": ENROLLMENT, "communityId": COMMUNITY, "digest": upgrade.digest(), "expiresAt": now + 600_000})), &a, Some(rid), now)
        });
        assert_eq!(upgrade_legacy(&waiting, &a, this_pc, &pending, now), Err(LegacyUpgradeError::StillWaiting));
        let approved_long_ago = |envelope: &Envelope, rid: &str| by_plan(envelope, rid, &|rid| {
            Reply::verify(&signed("authorization", rid, now, credential(&upgrade, now)), &a, Some(rid), now)
        });
        let state = upgrade_legacy(&waiting, &a, this_pc, &approved_long_ago, now).unwrap();
        assert_eq!((state.plan.as_ref(), state.enrolled.as_ref()), (Some(&upgrade), Some(&enrollment())),
            "a request approved more than ACCESS_PLAN_MS ago keeps the plan the issuer holds, not the older accepted one");
        let expired = |envelope: &Envelope, rid: &str| by_plan(envelope, rid, &|rid| {
            Reply::verify(&signed("registration-absent", rid, now, json!({"communityId": COMMUNITY, "profileId": PROFILE, "deviceId": DEVICE,
                "planDigest": upgrade.digest(), "originalRequestId": null, "originalRequestHash": null, "originalIssuedAt": null})), &a, Some(rid), now)
        });
        let state = upgrade_legacy(&waiting, &a, this_pc, &expired, now).unwrap();
        assert_eq!((state.plan.as_ref(), state.enrolled.as_ref()), (Some(&accepted), Some(&enrollment())));

        // A requested plan other than the accepted one, with nothing open, is also looked up.
        let asked = EnrollmentState::from_legacy(&legacy(4, Some(&upgrade), Some(&accepted), Some(&enrollment())), PROFILE).unwrap();
        let none = |envelope: &Envelope, rid: &str| {
            let fields = read_only(envelope);
            assert_eq!((&fields[1], fields[6].as_array().unwrap().len()), (&json!("recover-registration"), 1));
            Reply::verify(&signed("registration-absent", rid, now, json!({"communityId": COMMUNITY, "profileId": PROFILE, "deviceId": DEVICE,
                "planDigest": upgrade.digest(), "originalRequestId": null, "originalRequestHash": null, "originalIssuedAt": null})), &a, Some(rid), now)
        };
        let state = upgrade_legacy(&asked, &a, this_pc, &none, now).unwrap();
        assert_eq!((state.plan.as_ref(), state.enrolled.as_ref()), (Some(&accepted), Some(&enrollment())));

        // Never accepted, but the lost request was: its plan and the issuer's enrollment.
        let mut first = legacy(4, Some(&upgrade), None, None);
        first["inFlight"] = original.to_value();
        let first = EnrollmentState::from_legacy(&first, PROFILE).unwrap();
        let state = upgrade_legacy(&first, &a, this_pc, &registered, now).unwrap();
        assert_eq!((state.plan.as_ref(), state.enrolled.as_ref()), (Some(&upgrade), Some(&enrollment())));
    }

    #[test]
    fn the_agent_device_id_comes_from_a_full_sidecar_portal_json() {
        let device = "0f8e2c4a-1b3d-4e5f-8a9b-0c1d2e3f4a5b";
        let portal = |items: usize| {
            let item = json!({"id": "x".repeat(36), "name": "북마크", "url": format!("https://example.invalid/{}", "p".repeat(200))});
            serde_json::to_vec(&json!({"deviceId": device, "deviceName": "2호", "items": vec![item; items], "categories": []})).unwrap()
        };
        // Past the Viewer's earlier 32 KB read, as a portal.json with synced items already is.
        let synced = portal(400);
        assert!(synced.len() > 32_768);
        assert_eq!(portal_agent_device_id(synced.as_slice()).unwrap(), device);
        assert_eq!(portal_agent_device_id(portal(0).as_slice()).unwrap(), device);
        // Refused, never guessed: no deviceId, an uppercase or malformed one, broken JSON, or a file past the bound.
        let unconfirmed = |bytes: &[u8]| matches!(portal_agent_device_id(bytes), Err(PortalDeviceIdError::Unconfirmed));
        assert!(unconfirmed(br#"{"items":[]}"#));
        assert!(unconfirmed(&serde_json::to_vec(&json!({"deviceId": device.to_uppercase()})).unwrap()));
        assert!(unconfirmed(br#"{"deviceId":"not-a-uuid"}"#));
        assert!(unconfirmed(br#"{"deviceId":"#));
        // A valid portal.json of exactly `size` bytes.
        let sized = |size: usize| {
            let mut bytes = serde_json::to_vec(&json!({"deviceId": device, "pad": ""})).unwrap();
            bytes.truncate(bytes.len() - 2);
            bytes.resize(size - 2, b' ');
            bytes.extend(br#""}"#);
            assert_eq!(bytes.len(), size);
            bytes
        };
        assert_eq!(portal_agent_device_id(sized(PORTAL_MAX_BYTES as usize).as_slice()).unwrap(), device);
        assert!(unconfirmed(&sized(PORTAL_MAX_BYTES as usize + 1)), "one byte past the bound");
        struct Broken;
        impl std::io::Read for Broken {
            fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
                Err(std::io::Error::other("unreadable"))
            }
        }
        assert!(matches!(portal_agent_device_id(Broken), Err(PortalDeviceIdError::Unreadable(_))));
    }
}
