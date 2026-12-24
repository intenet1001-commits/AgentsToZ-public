//! Service-side command and lease state for the Windows component authority.
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::{
    authorization_digest, b64, id, object, AccessError, Authority, ComponentLease,
    ComponentSignRequest, Envelope, LEASE_MS,
};

pub use super::authority_frame::{
    decode_service_response, encode_service_request, MAX_SERVICE_FRAME,
};

const CONTROL_CAPABILITIES: [&str; 4] = [
    "agent.communicate",
    "computer-use.agent-settings",
    "computer-use.browser",
    "teams.run",
];

pub enum ComponentCommand<'a> {
    Context,
    Adapter(&'a str),
    Refresh {
        request_id: String,
        envelope: Envelope,
    },
    Sign(ComponentSignRequest<'a>),
}

impl<'a> ComponentCommand<'a> {
    pub fn parse(value: &'a Value) -> Result<Self, AccessError> {
        match value.get("operation").and_then(Value::as_str) {
            Some("community-component-context") => {
                object(value, &["operation"])?;
                Ok(Self::Context)
            }
            Some("community-adapter-authorize") => {
                let fields = object(value, &["operation", "capability"])?;
                match fields["capability"].as_str() {
                    Some(capability @ ("computer-use.agent-settings" | "computer-use.browser")) => {
                        Ok(Self::Adapter(capability))
                    }
                    _ => Err(AccessError::Malformed),
                }
            }
            Some("community-component-refresh") => {
                let fields = object(value, &["operation", "requestId", "envelope"])?;
                Ok(Self::Refresh {
                    request_id: id(&fields["requestId"])?,
                    envelope: Envelope::from_value(&fields["envelope"])?,
                })
            }
            Some("community-component-sign") => Ok(Self::Sign(ComponentSignRequest::parse(value)?)),
            _ => Err(AccessError::Malformed),
        }
    }
}

pub struct ComponentAuthorityState {
    authority: Authority,
    lease: ComponentLease,
    pinned_key: [u8; 65],
    local_off: bool,
    active_window: Option<(Instant, Instant)>,
}

impl ComponentAuthorityState {
    /// The service reads the record from its protected store. Recovery permits status refresh,
    /// and a newly persisted issuer reply establishes a monotonic window for other signatures.
    pub fn recover(
        authority: Authority,
        stored_envelope: &Envelope,
        device_id: &str,
        pinned_key: [u8; 65],
        local_off: bool,
        now: u64,
    ) -> Result<Self, AccessError> {
        let lease =
            ComponentLease::recover_approved_binding(&authority, stored_envelope, device_id, now)?;
        if lease.0.control_key.as_deref() != Some(&b64(&pinned_key)) {
            return Err(AccessError::WrongCommunity);
        }
        Ok(Self {
            authority,
            lease,
            pinned_key,
            local_off,
            active_window: None,
        })
    }

    pub fn context(&self) -> Value {
        let lease = &self.lease.0;
        let capabilities: Vec<_> = CONTROL_CAPABILITIES
            .into_iter()
            .filter(|cap| lease.has(cap))
            .collect();
        json!({
            "success":true, "halted":false, "communityProtocolVersion":3,
            "configured":true, "storeAvailable":true,
            "authority":{
                "origin":self.authority.origin, "profileId":self.authority.profile_id,
                "issuerPublicKey":b64(self.authority.issuer.to_encoded_point(false).as_bytes())
            },
            "binding":{
                "candidatePrepared":true, "profileId":lease.profile_id,
                "deviceId":lease.device_id, "controlKey":b64(&self.pinned_key),
                "revision":lease.revision, "localOff":self.local_off,
                "agentDeviceId":lease.agent_device_id, "communityId":lease.community_id,
                "enrollmentId":lease.enrollment_id, "capabilities":capabilities
            }
        })
    }

    fn active(&self, now: u64, tick: Instant) -> bool {
        self.lease.0.is_current(now)
            && self
                .active_window
                .is_some_and(|(start, end)| tick >= start && tick < end)
    }

    pub fn refresh(
        &mut self,
        request_id: &str,
        envelope: &Envelope,
        now: u64,
        tick: Instant,
        persist: impl FnOnce(&Envelope) -> Result<(), AccessError>,
    ) -> Result<Value, AccessError> {
        if self.local_off {
            return Err(AccessError::Service("community-local-off".into()));
        }
        // A status reply is an individual authorization. A directory reply must stay read-only.
        let reply = super::verified_reply(
            &self.authority,
            envelope,
            Some(request_id),
            now,
            super::SKEW_MS,
        )?;
        if reply.kind != "authorization" {
            return Err(AccessError::Malformed);
        }
        let current = &self.lease.0;
        let candidate =
            ComponentLease::from_verified_reply(&self.authority, &reply, &current.device_id, now)?;
        let next = &candidate.0;
        let same_policy = authorization_digest(next) == authorization_digest(current);
        if next.community_id != current.community_id
            || next.enrollment_id != current.enrollment_id
            || next.agent_device_id != current.agent_device_id
            || next.control_key != current.control_key
            || next.key_epoch != current.key_epoch
            || next.revision < current.revision
            || (next.revision == current.revision && !same_policy)
        {
            return Err(AccessError::WrongCommunity);
        }
        let requested = json!({
            "success":true, "halted":false, "installed":true,
            "revision":next.revision, "expiresAt":next.expires_at
        });
        if next.issued_at < current.issued_at
            || (next.issued_at == current.issued_at
                && (same_policy || next.expires_at < current.expires_at))
        {
            if same_policy && next.expires_at <= current.expires_at && self.active(now, tick) {
                return Ok(requested);
            }
            return Err(AccessError::Expired);
        }
        let remaining = next
            .expires_at
            .checked_sub(now)
            .filter(|millis| *millis > 0)
            .ok_or(AccessError::Expired)?;
        let end = tick
            .checked_add(Duration::from_millis(remaining.min(LEASE_MS)))
            .ok_or(AccessError::Expired)?;
        if let Err(error) = persist(envelope) {
            self.active_window = None;
            return Err(error);
        }
        self.lease = candidate;
        self.active_window = Some((tick, end));
        Ok(requested)
    }

    /// The trusted service handles the person's local-off action outside the component wire protocol.
    pub fn disable(
        &mut self,
        persist_off: impl FnOnce() -> Result<(), AccessError>,
    ) -> Result<(), AccessError> {
        self.local_off = true;
        self.active_window = None;
        persist_off()
    }

    #[cfg(any(windows, test))]
    fn adapter_witness(
        &self,
        capability: &str,
        now: u64,
        tick: Instant,
    ) -> Result<Value, AccessError> {
        if self.local_off || !self.active(now, tick) || !self.lease.0.has(capability) {
            return Err(AccessError::Expired);
        }
        let (_, end) = self.active_window.ok_or(AccessError::Expired)?;
        let remaining = end.saturating_duration_since(tick).as_millis() as u64;
        let lease = &self.lease.0;
        let expires = lease.expires_at.min(now.saturating_add(remaining));
        if expires <= now {
            return Err(AccessError::Expired);
        }
        Ok(json!({
            "success":true, "halted":false, "authorized":true, "capability":capability,
            "communityId":lease.community_id, "profileId":lease.profile_id,
            "deviceId":lease.device_id, "revision":lease.revision, "expiresAt":expires,
            "desktopGrant":false
        }))
    }

    #[cfg(any(windows, test))]
    fn authorize_sign(
        &self,
        request: &ComponentSignRequest<'_>,
        now: u64,
        tick: Instant,
    ) -> Result<(), AccessError> {
        if self.local_off {
            return Err(AccessError::Service("community-local-off".into()));
        }
        let status = matches!(request.intent, super::Intent::Access(value) if value["operation"] == "component-status");
        if !status && !self.active(now, tick) {
            return Err(AccessError::Expired);
        }
        Ok(())
    }
}

#[cfg(windows)]
fn wall_time_ms() -> Result<u64, AccessError> {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .and_then(|age| u64::try_from(age.as_millis()).ok())
        .ok_or(AccessError::Expired)
}

#[cfg(any(windows, test))]
pub(crate) fn unregistered_windows_frame(
    body: &[u8],
    prepare: impl FnOnce(&str, &str, &str) -> Result<[u8; 65], AccessError>,
    activate: impl FnOnce(&Value, &Value) -> Result<(), AccessError>,
) -> Option<Vec<u8>> {
    super::authority_frame::service_reply(body, |value| match ComponentCommand::parse(value) {
        Ok(ComponentCommand::Context) => json!({
            "success":true, "halted":false, "communityProtocolVersion":3,
            "configured":false, "storeAvailable":true, "authority":null, "binding":null
        }),
        _ if value["operation"] == "windows-ops-prepare" => {
            let result = (|| {
                let fields = object(
                    value,
                    &["operation", "profileId", "deviceId", "agentDeviceId"],
                )?;
                let profile = id(&fields["profileId"])?;
                let device = id(&fields["deviceId"])?;
                let agent_device = id(&fields["agentDeviceId"])?;
                prepare(&profile, &device, &agent_device)
            })();
            match result {
                Ok(public_key) => json!({"success":true,"controlKey":b64(&public_key)}),
                Err(error) => windows_ops_preparation_refusal(error),
            }
        }
        _ if value["operation"] == "windows-ops-activate" => {
            let result = (|| {
                let fields = object(value, &["operation", "plan", "grant"])?;
                activate(&fields["plan"], &fields["grant"])
            })();
            match result {
                Ok(()) => json!({"success":true,"installed":true}),
                Err(_) => json!({"success":false,"code":"windows-ops-activation-refused"}),
            }
        }
        _ => {
            json!({"success":false,"code":"community-component-enrollment-required","notDispatched":true})
        }
    })
}

#[cfg(any(windows, test))]
fn windows_ops_preparation_refusal(error: AccessError) -> Value {
    let mut native_status = None;
    let reason = match error {
        AccessError::Malformed => "invalid-request",
        AccessError::WrongCommunity => "binding-mismatch",
        AccessError::Signer(code) => match code.as_str() {
            "COMPONENT_TPM_PROFILE_MISMATCH" => "profile-mismatch",
            "COMPONENT_TPM_CONSOLE_SESSION" => "console-required",
            "COMPONENT_TPM_PIPE_CLIENT_USER" => "account-unverified",
            "COMPONENT_TPM_STORE_PREPARATION" => "store-unavailable",
            "COMPONENT_TPM_KEY_ALREADY_PRESENT" => "key-already-present",
            "COMPONENT_TPM_PROVIDER_POLICY" => "provider-policy",
            _ => {
                native_status = code
                    .strip_prefix("NCRYPT_")
                    .filter(|hex| hex.len() == 8)
                    .and_then(|hex| u32::from_str_radix(hex, 16).ok());
                if native_status.is_some() {
                    "tpm"
                } else {
                    "refused"
                }
            }
        },
        _ => "refused",
    };
    let mut response =
        json!({"success":false,"code":"windows-ops-preparation-refused","reason":reason});
    if let Some(status) = native_status {
        response["nativeStatus"] = json!(status);
    }
    response
}

#[cfg(windows)]
impl ComponentAuthorityState {
    /// Decodes one bounded request from the pipe owned by the authenticated Main connection.
    pub fn dispatch_windows_frame(
        &mut self,
        peer: &crate::tpm::VerifiedAuthorityPeer<'_>,
        body: &[u8],
        persist: impl FnOnce(&Envelope) -> Result<(), AccessError>,
    ) -> Option<Vec<u8>> {
        super::authority_frame::service_reply(body, |value| {
            self.dispatch_windows(peer, value, persist)
        })
    }

    /// Called from the authority's server after peer authentication and loading protected state.
    /// Both clocks come from the service; browser or sidecar JSON cannot supply them.
    pub fn dispatch_windows(
        &mut self,
        peer: &crate::tpm::VerifiedAuthorityPeer<'_>,
        value: &Value,
        persist: impl FnOnce(&Envelope) -> Result<(), AccessError>,
    ) -> Value {
        let result = (|| {
            peer.require_connection()?;
            let command = ComponentCommand::parse(value)?;
            match command {
                ComponentCommand::Context => Ok(self.context()),
                ComponentCommand::Adapter(capability) => {
                    peer.require_console()?;
                    self.adapter_witness(capability, wall_time_ms()?, Instant::now())
                }
                ComponentCommand::Refresh {
                    request_id,
                    envelope,
                } => {
                    peer.require_console()?;
                    self.refresh(
                        &request_id,
                        &envelope,
                        wall_time_ms()?,
                        Instant::now(),
                        persist,
                    )
                }
                ComponentCommand::Sign(request) => {
                    let now = wall_time_ms()?;
                    self.authorize_sign(&request, now, Instant::now())?;
                    let signer = crate::tpm::ServiceComponentKey::open(
                        &self.authority.profile_id,
                        &self.pinned_key,
                    )?;
                    let mut result =
                        signer.sign_component(&request, peer, &self.authority, &self.lease, now)?;
                    self.authorize_sign(&request, wall_time_ms()?, Instant::now())?;
                    let response = result.as_object_mut().ok_or(AccessError::Malformed)?;
                    response.insert("success".into(), json!(true));
                    response.insert("halted".into(), json!(false));
                    Ok(result)
                }
            }
        })();
        result.unwrap_or_else(|error| {
            let code = match error {
                AccessError::Malformed => "operation-not-allowed",
                AccessError::Service(code) if code == "community-local-off" => {
                    "community-local-off"
                }
                AccessError::Signer(code) if code == "COMPONENT_TPM_CONSOLE_SESSION" => {
                    "screen-locked"
                }
                _ => "community-component-refused",
            };
            json!({"success":false, "halted":true, "code":code, "notDispatched":true})
        })
    }
}

#[cfg(test)]
#[test]
fn native_ops_preparation_rejects_supplied_user_identity() {
    let id = crate::value::new_id();
    let profile = crate::value::new_id();
    let device = crate::value::new_id();
    let agent_device = crate::value::new_id();
    let request = json!({"operation":"windows-ops-prepare","profileId":profile,"deviceId":device,"agentDeviceId":agent_device});
    let body = encode_service_request(&id, request.clone()).unwrap();
    let response = unregistered_windows_frame(
        &body,
        |p, d, a| {
            assert_eq!(p, profile);
            assert_eq!(d, device);
            assert_eq!(a, agent_device);
            Ok([4; 65])
        },
        |_, _| unreachable!(),
    )
    .unwrap();
    assert_eq!(
        decode_service_response(&id, &response).unwrap()["controlKey"],
        b64(&[4; 65])
    );
    let mut invalid = request;
    invalid["userSid"] = json!("S-1-5-19");
    let body = encode_service_request(&id, invalid).unwrap();
    let response =
        unregistered_windows_frame(&body, |_, _, _| unreachable!(), |_, _| unreachable!()).unwrap();
    assert_eq!(
        decode_service_response(&id, &response).unwrap()["success"],
        false
    );
}

#[cfg(test)]
#[test]
fn native_ops_preparation_returns_only_fixed_refusal_reasons_and_numeric_status() {
    let id = crate::value::new_id();
    let body = encode_service_request(
        &id,
        json!({
            "operation":"windows-ops-prepare",
            "profileId":crate::value::new_id(),
            "deviceId":crate::value::new_id(),
            "agentDeviceId":crate::value::new_id()
        }),
    ).unwrap();
    for (error, reason, status) in [
        (AccessError::WrongCommunity, "binding-mismatch", None),
        (
            AccessError::Signer("COMPONENT_TPM_PROFILE_MISMATCH".into()),
            "profile-mismatch",
            None,
        ),
        (
            AccessError::Signer("COMPONENT_TPM_CONSOLE_SESSION".into()),
            "console-required",
            None,
        ),
        (AccessError::Signer("NCRYPT_80090030".into()), "tpm", Some(0x80090030u32)),
        (AccessError::Signer("unexpected private text".into()), "refused", None),
    ] {
        let frame =
            unregistered_windows_frame(&body, |_, _, _| Err(error), |_, _| unreachable!()).unwrap();
        let result = decode_service_response(&id, &frame).unwrap();
        assert_eq!(result["success"], false);
        assert_eq!(result["code"], "windows-ops-preparation-refused");
        assert_eq!(result["reason"], reason);
        assert_eq!(result["nativeStatus"], json!(status));
        assert!(!result.to_string().contains("unexpected private text"));
    }
}

#[cfg(test)]
#[test]
fn unregistered_windows_authority_only_reports_context() {
    let id = crate::value::new_id();
    let exchange = |request| {
        let input = encode_service_request(&id, request).unwrap();
        let output =
            unregistered_windows_frame(&input, |_, _, _| unreachable!(), |_, _| unreachable!())
                .unwrap();
        decode_service_response(&id, &output).unwrap()
    };
    let pending = exchange(json!({"operation":"community-component-context"}));
    assert_eq!(
        pending,
        json!({
            "success":true,"halted":false,"communityProtocolVersion":3,
            "configured":false,"storeAvailable":true,"authority":null,"binding":null
        })
    );
    for request in [
        json!({"operation":"community-adapter-authorize","capability":"computer-use.browser"}),
        json!({"operation":"community-component-sign"}),
        json!({"operation":"community-component-refresh"}),
        json!({"operation":"community-component-context","deviceId":id}),
    ] {
        let refusal = exchange(request);
        assert_eq!(refusal["success"], false);
        assert_eq!(refusal["notDispatched"], true);
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::super::tests::{fixture, issuer_body, sign_request, signed_reply, test_signing_key};
    use super::*;
    use p256::ecdsa::SigningKey;

    struct Example {
        issuer: SigningKey,
        authority: Authority,
        binding: Value,
        key: [u8; 65],
        now: u64,
        tick: Instant,
    }

    const REQUEST_ID: &str = "12345678-1234-1234-1234-123456789abc";

    impl Example {
        fn new() -> Self {
            let fixture = fixture();
            let issuer = test_signing_key(13);
            let mut binding = issuer_body(&fixture, "receiver");
            let key: [u8; 65] = test_signing_key(14)
                .verifying_key()
                .to_encoded_point(false)
                .as_bytes()
                .try_into()
                .unwrap();
            binding["controlKey"] = json!(b64(&key));
            let authority = Authority::new(
                "https://fixture.workers.dev",
                &b64(issuer.verifying_key().to_encoded_point(false).as_bytes()),
                binding["profileId"].as_str().unwrap(),
            )
            .unwrap();
            Self {
                issuer,
                authority,
                binding,
                key,
                now: fixture["now"].as_u64().unwrap(),
                tick: Instant::now(),
            }
        }

        fn envelope(&self, at: u64, changed: impl FnOnce(&mut Value)) -> Envelope {
            let mut binding = self.binding.clone();
            binding["issuedAt"] = json!(at);
            binding["expiresAt"] = json!(at + LEASE_MS);
            changed(&mut binding);
            Envelope::from_value(&signed_reply(
                &self.issuer,
                "authorization",
                REQUEST_ID,
                at,
                binding,
            ))
            .unwrap()
        }

        fn recover(&self) -> ComponentAuthorityState {
            ComponentAuthorityState::recover(
                self.authority.clone(),
                &self.envelope(self.now, |_| {}),
                self.binding["deviceId"].as_str().unwrap(),
                self.key,
                false,
                self.now,
            )
            .unwrap()
        }

        fn access(&self, operation: &str) -> Value {
            sign_request(
                "agent",
                json!({"kind":"access","request":{"operation":operation}}),
            )
        }
    }

    #[cfg(windows)]
    pub(crate) fn native_test_registration() -> (Authority, Envelope, String, [u8; 65], u64) {
        let example = Example::new();
        let envelope = example.envelope(example.now, |_| {});
        let device = example.binding["deviceId"].as_str().unwrap().to_owned();
        (
            example.authority,
            envelope,
            device,
            example.key,
            example.now,
        )
    }

    #[cfg(windows)]
    pub(crate) fn native_test_activation(
    ) -> (Authority, crate::enrollment::AccessPlan, Envelope, u64) {
        let example = Example::new();
        let envelope = example.envelope(example.now, |body| {
            body["version"] = json!(1);
            body.as_object_mut().unwrap().remove("authenticationPolicy");
        });
        let body = &example.binding;
        let plan = crate::enrollment::AccessPlan::from_value(&json!({
            "version":1,"kind":"desktop","profileId":body["profileId"],"deviceId":body["deviceId"],
            "name":body["name"],"hostKey":body["hostPublicKey"],"biometricKey":body["biometricPublicKey"],
            "operationKey":body["publicKey"],"controlKey":body["controlKey"],"agentDeviceId":body["agentDeviceId"],
            "capabilities":body["capabilities"]
        })).unwrap();
        (example.authority, plan, envelope, example.now)
    }

    #[cfg(windows)]
    pub(crate) fn recover_native_test_binding() -> ComponentAuthorityState {
        Example::new().recover()
    }

    #[test]
    fn windows_authority_context_and_commands_match_the_native_wire_shapes() {
        let fixture = Example::new();
        let state = fixture.recover();
        let context = state.context();
        assert_eq!(context.as_object().unwrap().len(), 7);
        assert_eq!(context["binding"].as_object().unwrap().len(), 10);
        assert_eq!(context["binding"]["controlKey"], b64(&fixture.key));
        assert_eq!(context["binding"]["localOff"], false);
        assert!(matches!(
            ComponentCommand::parse(&json!({"operation":"community-component-context"})),
            Ok(ComponentCommand::Context)
        ));
        let env = fixture.envelope(fixture.now, |_| {});
        let refresh = json!({"operation":"community-component-refresh","requestId":REQUEST_ID,"envelope":env.to_value()});
        assert!(matches!(
            ComponentCommand::parse(&refresh),
            Ok(ComponentCommand::Refresh { .. })
        ));
        assert!(ComponentCommand::parse(
            &json!({"operation":"community-component-context","path":"caller data"})
        )
        .is_err());
        assert!(ComponentCommand::parse(&json!({"operation":"community-component-refresh","requestId":"wrong","envelope":env.to_value()})).is_err());
    }

    #[test]
    fn windows_adapter_requires_an_active_grant_and_caps_its_witness_at_the_monotonic_deadline() {
        let mut fixture = Example::new();
        fixture.binding["capabilities"] = json!(["computer-use.browser"]);
        let mut state = fixture.recover();
        let now = fixture.now + 1;
        let request =
            json!({"operation":"community-adapter-authorize","capability":"computer-use.browser"});
        assert!(matches!(
            ComponentCommand::parse(&request),
            Ok(ComponentCommand::Adapter("computer-use.browser"))
        ));
        assert!(ComponentCommand::parse(
            &json!({"operation":"community-adapter-authorize","capability":"agent.communicate"})
        )
        .is_err());
        assert!(state
            .adapter_witness("computer-use.browser", now, fixture.tick)
            .is_err());
        state
            .refresh(
                REQUEST_ID,
                &fixture.envelope(now, |_| {}),
                now,
                fixture.tick,
                |_| Ok(()),
            )
            .unwrap();
        assert!(state
            .adapter_witness("computer-use.agent-settings", now, fixture.tick)
            .is_err());
        let witness = state
            .adapter_witness(
                "computer-use.browser",
                now,
                fixture.tick + Duration::from_millis(5_000),
            )
            .unwrap();
        assert_eq!(witness.as_object().unwrap().len(), 10);
        assert_eq!(witness["desktopGrant"], false);
        assert_eq!(witness["expiresAt"], now + LEASE_MS - 5_000);
        state.disable(|| Ok(())).unwrap();
        assert!(state
            .adapter_witness("computer-use.browser", now, fixture.tick)
            .is_err());
    }

    #[test]
    fn windows_authority_requires_durable_refresh_before_current_lease_signing() {
        let fixture = Example::new();
        let mut state = fixture.recover();
        let fresh = fixture.envelope(fixture.now + 1, |_| {});
        let sign = fixture.access("component-directory");
        let request = ComponentSignRequest::parse(&sign).unwrap();
        let status = fixture.access("component-status");
        let status = ComponentSignRequest::parse(&status).unwrap();
        assert!(state
            .authorize_sign(&status, fixture.now, fixture.tick)
            .is_ok());
        assert_eq!(
            state.authorize_sign(&request, fixture.now, fixture.tick),
            Err(AccessError::Expired)
        );
        assert!(state
            .refresh(REQUEST_ID, &fresh, fixture.now + 1, fixture.tick, |_| Err(
                AccessError::Malformed
            ))
            .is_err());
        assert_eq!(
            state.authorize_sign(&request, fixture.now + 1, fixture.tick),
            Err(AccessError::Expired)
        );
        let applied = state
            .refresh(
                REQUEST_ID,
                &fresh,
                fixture.now + 1,
                fixture.tick,
                |written| {
                    assert_eq!(written, &fresh);
                    Ok(())
                },
            )
            .unwrap();
        assert_eq!(applied.as_object().unwrap().len(), 5);
        assert_eq!(applied["expiresAt"], fixture.now + 1 + LEASE_MS);
        assert!(state
            .authorize_sign(&request, fixture.now + 1, fixture.tick)
            .is_ok());
        let monotonic_end = fixture.tick + Duration::from_millis(LEASE_MS);
        assert_eq!(
            state.authorize_sign(&request, fixture.now + 1, monotonic_end),
            Err(AccessError::Expired)
        );
        assert_eq!(
            state.authorize_sign(&request, fixture.now + 1 + LEASE_MS, fixture.tick),
            Err(AccessError::Expired)
        );
    }

    #[test]
    fn windows_authority_cannot_extend_an_old_receipt_or_use_an_uncommitted_refresh() {
        let fixture = Example::new();
        let mut state = fixture.recover();
        let now = fixture.now + 3;
        let short = fixture.envelope(now, |row| row["expiresAt"] = json!(now + 20_000));
        state
            .refresh(REQUEST_ID, &short, now, fixture.tick, |_| Ok(()))
            .unwrap();
        let older_but_longer = fixture.envelope(now - 1, |_| {});
        assert!(state
            .refresh(REQUEST_ID, &older_but_longer, now, fixture.tick, |_| {
                panic!("a superseded reply cannot be written")
            })
            .is_err());
        let newer = fixture.envelope(now + 1, |_| {});
        let sign = fixture.access("component-directory");
        let sign = ComponentSignRequest::parse(&sign).unwrap();
        assert!(state.authorize_sign(&sign, now, fixture.tick).is_ok());
        assert!(state
            .refresh(REQUEST_ID, &newer, now + 1, fixture.tick, |_| {
                Err(AccessError::Malformed)
            })
            .is_err());
        assert_eq!(state.lease.0.issued_at, now);
        assert_eq!(
            state.authorize_sign(&sign, now + 1, fixture.tick),
            Err(AccessError::Expired)
        );
    }

    #[test]
    fn windows_authority_fences_replay_changed_policy_and_local_off() {
        let fixture = Example::new();
        let mut state = fixture.recover();
        let now = fixture.now + 2;
        let fresh = fixture.envelope(now, |_| {});
        let older = fixture.envelope(now - 1, |_| {});
        state
            .refresh(REQUEST_ID, &fresh, now, fixture.tick, |_| Ok(()))
            .unwrap();
        let no_write = |_: &Envelope| panic!("a refused or superseded lease reached the store");
        let receipt = state
            .refresh(REQUEST_ID, &older, now, fixture.tick, no_write)
            .unwrap();
        assert_eq!(receipt["expiresAt"], now - 1 + LEASE_MS);
        assert_eq!(state.lease.0.issued_at, now);
        let different = fixture.envelope(now + 1, |row| {
            row["capabilities"] = json!(["computer-use.browser"]);
        });
        assert!(state
            .refresh(REQUEST_ID, &different, now + 1, fixture.tick, no_write)
            .is_err());
        assert!(state
            .refresh(
                "12345678-1234-1234-1234-123456789abd",
                &fresh,
                now,
                fixture.tick,
                no_write
            )
            .is_err());
        assert!(state.disable(|| Err(AccessError::Malformed)).is_err());
        assert_eq!(state.context()["binding"]["localOff"], true);
        let status = fixture.access("component-status");
        assert!(state
            .authorize_sign(
                &ComponentSignRequest::parse(&status).unwrap(),
                now,
                fixture.tick
            )
            .is_err());
        assert!(state
            .refresh(REQUEST_ID, &fresh, now, fixture.tick, no_write)
            .is_err());
    }
}
