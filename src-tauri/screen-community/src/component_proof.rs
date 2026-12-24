//! Community component signing policy for the Windows authority.
//! The Control key has its own purpose and signed domains, independent of the Screen keys.

use serde_json::{json, Value};

use crate::access::{
    authorization_digest, hex, AccessError, AccessRequest, Authority, Authorization, DeviceKind,
    Envelope, Reply, Signer, LEASE_MS, REQUEST_DOMAIN,
};
use crate::value::{b64, id, integer, key_text, object, unb64};

pub mod authority;
mod authority_frame;

const SKEW_MS: u64 = 60_000;
const MOBILE_FUTURE_MS: u64 = 5_000;
const MOBILE_IDLE_LIMIT_MS: u64 = 3_600_000;
const MOBILE_USE_POLICY_DOMAIN: &[u8] = b"agentstoz.community-mobile-control/use-policy/v2\0";
const MOBILE_TRANSCRIPT_DOMAIN: &[u8] = b"agentstoz.community-mobile-control/transcript/v2\0";
const MOBILE_HOST_PROOF_DOMAIN: &[u8] = b"agentstoz.community-mobile-control/proof/v2\0host\0";
const DESKTOP_FIELDS: &[&str] = &[
    "version",
    "purpose",
    "profileId",
    "communityId",
    "senderDeviceId",
    "receiverDeviceId",
    "senderAgentDeviceId",
    "receiverAgentDeviceId",
    "senderEnrollmentId",
    "receiverEnrollmentId",
    "senderCertificateHash",
    "receiverCertificateHash",
    "session",
    "instance",
    "receiverBootId",
    "senderEphemeral",
    "receiverEphemeral",
    "senderNonce",
    "receiverNonce",
];
const MOBILE_FIELDS: &[&str] = &[
    "version",
    "purpose",
    "profileId",
    "communityId",
    "channelId",
    "senderKind",
    "receiverKind",
    "senderDeviceId",
    "receiverDeviceId",
    "senderEnrollmentId",
    "receiverEnrollmentId",
    "senderPolicyDigest",
    "receiverPolicyDigest",
    "senderUseId",
    "senderUsePublicKey",
    "senderUsePolicyDigest",
    "senderConnectionId",
    "receiverConnectionId",
    "receiverBootId",
    "receiverInstance",
    "senderEphemeral",
    "receiverEphemeral",
    "senderNonce",
    "receiverNonce",
];

/// Keep the issuer-authenticated credential private so a caller cannot construct a signing lease from raw JSON.
pub struct ComponentLease(Authorization);

impl ComponentLease {
    /// Recover the binding from the service's protected, previously approved record.
    /// After lease expiry this binding can sign only a status refresh.
    pub fn recover_approved_binding(
        authority: &Authority,
        stored_envelope: &Envelope,
        device_id: &str,
        now: u64,
    ) -> Result<Self, AccessError> {
        if now > 9_007_199_254_680_991 {
            return Err(AccessError::Malformed);
        }
        let reply = Reply::verify(stored_envelope, authority, None, now)?;
        if reply.issued_at > now {
            return Err(AccessError::Expired);
        }
        Self::verify(authority, stored_envelope, None, device_id, reply.issued_at)
    }

    pub fn verify(
        authority: &Authority,
        envelope: &Envelope,
        request_id: Option<&str>,
        device_id: &str,
        now: u64,
    ) -> Result<Self, AccessError> {
        let reply = verified_reply(authority, envelope, request_id, now, SKEW_MS)?;
        Self::from_verified_reply(authority, &reply, device_id, now)
    }

    fn from_verified_reply(
        authority: &Authority,
        reply: &Reply,
        device_id: &str,
        now: u64,
    ) -> Result<Self, AccessError> {
        let authorization = match reply.kind.as_str() {
            "authorization" => reply.authorization(authority, now)?,
            "directory" => {
                let rows = reply
                    .value
                    .as_array()
                    .filter(|rows| !rows.is_empty() && rows.len() <= 32)
                    .ok_or(AccessError::Malformed)?;
                let mut matches = rows.iter().filter(|row| row["deviceId"] == device_id);
                let selected = matches.next().ok_or(AccessError::WrongCommunity)?;
                if matches.next().is_some() {
                    return Err(AccessError::WrongCommunity);
                }
                Authorization::checked(selected, reply, authority, now)?
            }
            _ => return Err(AccessError::Malformed),
        };
        if authorization.device_kind != DeviceKind::Desktop
            || authorization.device_id != device_id
            || authorization.control_key.is_none()
            || authorization.expires_at <= authorization.issued_at
        {
            return Err(AccessError::WrongCommunity);
        }
        Ok(Self(authorization))
    }
}

enum Intent<'a> {
    Access(&'a Value),
    Relay {
        ticket: &'a Value,
        challenge: &'a Value,
    },
    Desktop {
        role: &'a str,
        transcript: &'a Value,
        own: &'a Value,
        peer: &'a Value,
    },
    MobileHost {
        transcript: &'a Value,
        own: &'a Value,
        controller: &'a Value,
        session: &'a Value,
    },
}

pub struct ComponentSignRequest<'a> {
    purpose: &'a str,
    capability: &'static str,
    intent: Intent<'a>,
}

impl<'a> ComponentSignRequest<'a> {
    pub fn parse(value: &'a Value) -> Result<Self, AccessError> {
        let request = object(value, &["operation", "purpose", "payload"])?;
        if request["operation"] != "community-component-sign" {
            return Err(AccessError::Malformed);
        }
        let purpose = text(&request["purpose"])?;
        let capability = match purpose {
            "agent" | "mobile-agent" => "agent.communicate",
            "teams" | "mobile-teams" => "teams.run",
            "mobile-agent-settings" => "computer-use.agent-settings",
            "mobile-browser" => "computer-use.browser",
            _ => return Err(AccessError::Malformed),
        };
        let payload = &request["payload"];
        let intent = match payload["kind"].as_str() {
            Some("access") => Intent::Access(&object(payload, &["kind", "request"])?["request"]),
            Some("relay-bind") => {
                let fields = object(payload, &["kind", "ticket", "challenge"])?;
                Intent::Relay {
                    ticket: &fields["ticket"],
                    challenge: &fields["challenge"],
                }
            }
            Some("handshake") if !purpose.starts_with("mobile-") => {
                let fields = object(
                    payload,
                    &[
                        "kind",
                        "role",
                        "transcript",
                        "ownAuthorization",
                        "peerAuthorization",
                    ],
                )?;
                let role = text(&fields["role"])?;
                if !["sender", "receiver"].contains(&role) {
                    return Err(AccessError::Malformed);
                }
                Intent::Desktop {
                    role,
                    transcript: &fields["transcript"],
                    own: &fields["ownAuthorization"],
                    peer: &fields["peerAuthorization"],
                }
            }
            Some("mobile-host-handshake") if purpose.starts_with("mobile-") => {
                let fields = object(
                    payload,
                    &[
                        "kind",
                        "transcript",
                        "ownAuthorization",
                        "controllerAuthorization",
                        "controllerUseSession",
                    ],
                )?;
                Intent::MobileHost {
                    transcript: &fields["transcript"],
                    own: &fields["ownAuthorization"],
                    controller: &fields["controllerAuthorization"],
                    session: &fields["controllerUseSession"],
                }
            }
            _ => return Err(AccessError::Malformed),
        };
        Ok(Self {
            purpose,
            capability,
            intent,
        })
    }

    /// The service supplies its own verified lease and component key after local policy admission.
    /// The caller selects a typed operation; only the canonical bytes constructed here reach the key.
    pub fn sign(
        &self,
        authority: &Authority,
        lease: &ComponentLease,
        signer: &dyn Signer,
        now: u64,
    ) -> Result<Value, AccessError> {
        let key = b64(&signer.public_key());
        let (bytes, access_payload) = self.bytes(authority, lease, now)?;
        if lease.0.control_key.as_deref() != Some(&key) {
            return Err(AccessError::WrongCommunity);
        }
        let signature = b64(&signer.sign(&bytes)?);
        Ok(match access_payload {
            Some(payload) => json!({"publicKey":key,"signature":signature,"payload":payload}),
            None => json!({"publicKey":key,"signature":signature}),
        })
    }

    fn bytes(
        &self,
        authority: &Authority,
        lease: &ComponentLease,
        now: u64,
    ) -> Result<(Vec<u8>, Option<String>), AccessError> {
        let own = &lease.0;
        let refreshing = matches!(self.intent, Intent::Access(request) if request["operation"] == "component-status");
        if (!refreshing && !own.is_current(now))
            || own.profile_id != authority.profile_id
            || !own.has(self.capability)
        {
            return Err(AccessError::Expired);
        }
        // Reverify against the service's current issuer; an authorization from another authority
        // with the same profile ID cannot be passed to a new service configuration.
        self.same_lease(
            authority,
            own,
            &own.envelope,
            if refreshing {
                own.issued_at.min(now)
            } else {
                now
            },
        )?;
        match self.intent {
            Intent::Access(request) => {
                let bytes = self.access(request, own, now)?;
                Ok(([REQUEST_DOMAIN, &bytes].concat(), Some(b64(&bytes))))
            }
            Intent::Relay { ticket, challenge } => {
                Ok((self.relay(authority, own, ticket, challenge, now)?, None))
            }
            Intent::Desktop {
                role,
                transcript,
                own: own_envelope,
                peer,
            } => {
                self.same_lease(authority, own, &Envelope::from_value(own_envelope)?, now)?;
                Ok((
                    self.desktop(authority, own, role, transcript, peer, now)?,
                    None,
                ))
            }
            Intent::MobileHost {
                transcript,
                own: own_envelope,
                controller,
                session,
            } => {
                self.same_lease(authority, own, &Envelope::from_value(own_envelope)?, now)?;
                Ok((
                    self.mobile(authority, own, transcript, controller, session, now)?,
                    None,
                ))
            }
        }
    }

    fn same_lease(
        &self,
        authority: &Authority,
        own: &Authorization,
        envelope: &Envelope,
        now: u64,
    ) -> Result<(), AccessError> {
        let candidate = ComponentLease::verify(authority, envelope, None, &own.device_id, now)?.0;
        if authorization_digest(&candidate) != authorization_digest(own) {
            return Err(AccessError::WrongCommunity);
        }
        Ok(())
    }

    fn access(
        &self,
        request: &Value,
        own: &Authorization,
        now: u64,
    ) -> Result<Vec<u8>, AccessError> {
        let fields = object(
            request,
            &[
                "operation",
                "requestId",
                "observedAt",
                "nonce",
                "actor",
                "args",
            ],
        )?;
        let operation = text(&fields["operation"])?;
        let at = integer(&fields["observedAt"])?;
        let args = fields["args"].as_array().ok_or(AccessError::Malformed)?;
        if at.abs_diff(now) > SKEW_MS
            || fields["actor"] != own.enrollment_id
            || args.first().and_then(Value::as_str) != Some(&own.community_id)
        {
            return Err(AccessError::WrongRequest);
        }
        match (operation, args.as_slice()) {
            ("component-status" | "component-directory", [_]) => {}
            ("component-ticket", [_, purpose, connection, role])
                if purpose == self.purpose
                    && id(connection).is_ok()
                    && (role == "host"
                        || (role == "client" && !self.purpose.starts_with("mobile-"))) => {}
            ("component-session", [_, purpose, controller, session])
                if self.purpose.starts_with("mobile-")
                    && purpose == self.purpose
                    && id(controller).is_ok()
                    && id(session).is_ok() => {}
            _ => return Err(AccessError::Malformed),
        }
        let request = AccessRequest::with(
            operation,
            Some(&own.enrollment_id),
            args.clone(),
            at,
            id(&fields["requestId"])?,
            nonce(&fields["nonce"])?,
        )?;
        Ok(request.bytes)
    }

    fn relay(
        &self,
        authority: &Authority,
        own: &Authorization,
        ticket: &Value,
        challenge: &Value,
        now: u64,
    ) -> Result<Vec<u8>, AccessError> {
        let reply = verified_reply(
            authority,
            &Envelope::from_value(ticket)?,
            None,
            now,
            SKEW_MS,
        )?;
        let body = object(
            &reply.value,
            &[
                "version",
                "ticketId",
                "communityId",
                "enrollmentId",
                "deviceId",
                "deviceKind",
                "connectionId",
                "publicKey",
                "purpose",
                "role",
                "sessionId",
                "revision",
                "issuedAt",
                "expiresAt",
                "leaseExpiresAt",
            ],
        )?;
        let ticket_id = id(&body["ticketId"])?;
        let role = text(&body["role"])?;
        let expires = integer(&body["expiresAt"])?;
        let lease_expires = integer(&body["leaseExpiresAt"])?;
        let at = reply.issued_at;
        if reply.kind != "ticket"
            || integer(&body["version"])? != 1
            || ticket_id != reply.request_id
            || body["communityId"] != own.community_id
            || body["enrollmentId"] != own.enrollment_id
            || body["deviceId"] != own.device_id
            || body["deviceKind"] != "desktop"
            || body["publicKey"].as_str() != own.control_key.as_deref()
            || body["purpose"] != self.purpose
            || !["host", "client"].contains(&role)
            || (self.purpose.starts_with("mobile-") && role != "host")
            || !body["sessionId"].is_null()
            || integer(&body["revision"])? != own.revision
            || integer(&body["issuedAt"])? != at
            || expires <= now
            || expires <= at
            || expires > at + 30_000
            || lease_expires < expires
            || lease_expires > at + LEASE_MS
        {
            return Err(AccessError::WrongCommunity);
        }
        json_bytes(&json!([
            "agentstoz.relay.bind/v2",
            ticket_id,
            id(&body["connectionId"])?,
            b64(&nonce(challenge)?)
        ]))
    }

    fn desktop(
        &self,
        authority: &Authority,
        own: &Authorization,
        role: &str,
        transcript: &Value,
        peer: &Value,
        now: u64,
    ) -> Result<Vec<u8>, AccessError> {
        let fields = object(transcript, DESKTOP_FIELDS)?;
        let peer_role = if role == "sender" {
            "receiver"
        } else {
            "sender"
        };
        let peer_id = id(&fields[&format!("{peer_role}DeviceId")])?;
        let peer =
            ComponentLease::verify(authority, &Envelope::from_value(peer)?, None, &peer_id, now)?.0;
        if integer(&fields["version"])? != 1
            || fields["purpose"] != self.purpose
            || fields["profileId"] != own.profile_id
            || fields["communityId"] != own.community_id
            || peer.community_id != own.community_id
            || peer.device_id == own.device_id
            || peer.enrollment_id == own.enrollment_id
            || peer.agent_device_id == own.agent_device_id
            || peer.control_key == own.control_key
            || !peer.has(self.capability)
        {
            return Err(AccessError::WrongCommunity);
        }
        for (label, auth) in [(role, own), (peer_role, &peer)] {
            if fields[&format!("{label}DeviceId")] != auth.device_id
                || fields[&format!("{label}EnrollmentId")] != auth.enrollment_id
                || auth.agent_device_id.is_none()
                || fields[&format!("{label}AgentDeviceId")].as_str()
                    != auth.agent_device_id.as_deref()
                || fields[&format!("{label}CertificateHash")] != authorization_digest(auth)
            {
                return Err(AccessError::WrongCommunity);
            }
        }
        for field in ["session", "instance", "receiverBootId"] {
            lower_hex(&fields[field], 32)?;
        }
        ephemeral(fields)?;
        let bytes = transcript_bytes(fields, DESKTOP_FIELDS)?;
        Ok([
            b"agentstoz.community-component.handshake/v1\0",
            role.as_bytes(),
            b"\0",
            &bytes,
        ]
        .concat())
    }

    fn mobile(
        &self,
        authority: &Authority,
        own: &Authorization,
        transcript: &Value,
        controller: &Value,
        session: &Value,
        now: u64,
    ) -> Result<Vec<u8>, AccessError> {
        let fields = object(transcript, MOBILE_FIELDS)?;
        let mobile = verified_reply(
            authority,
            &Envelope::from_value(controller)?,
            None,
            now,
            MOBILE_FUTURE_MS,
        )?
        .authorization(authority, now)?;
        let use_session = verified_reply(
            authority,
            &Envelope::from_value(session)?,
            None,
            now,
            MOBILE_FUTURE_MS,
        )?
        .session(&mobile, now)?;
        if mobile.version != 1
            || mobile.community_id != own.community_id
            || mobile.expires_at <= mobile.issued_at
            || use_session.expires_at <= use_session.issued_at
            || use_session.idle_expires_at <= now
            || !use_session.has(self.capability)
            || use_session.public_key == mobile.host_public_key
            || own.control_key.as_deref() == Some(&use_session.public_key)
            || mobile.device_id == own.device_id
            || mobile.enrollment_id == own.enrollment_id
        {
            return Err(AccessError::WrongCommunity);
        }
        let mobile_hash = authorization_digest(&mobile);
        let use_values = json!([
            1,
            authority.origin,
            b64(authority.issuer.to_encoded_point(false).as_bytes()),
            own.profile_id,
            own.community_id,
            mobile.enrollment_id,
            mobile.device_id,
            mobile.revision,
            mobile.key_epoch,
            use_session.session_id,
            use_session.public_key,
            use_session.capabilities,
            MOBILE_IDLE_LIMIT_MS
        ]);
        let use_hash = hex(&crate::sha256(
            &[MOBILE_USE_POLICY_DOMAIN, &json_bytes(&use_values)?].concat(),
        ));
        if integer(&fields["version"])? != 2
            || fields["purpose"] != self.purpose
            || fields["senderKind"] != "mobile"
            || fields["receiverKind"] != "desktop"
            || fields["profileId"] != own.profile_id
            || fields["communityId"] != own.community_id
            || fields["senderDeviceId"] != mobile.device_id
            || fields["senderEnrollmentId"] != mobile.enrollment_id
            || fields["receiverDeviceId"] != own.device_id
            || fields["receiverEnrollmentId"] != own.enrollment_id
            || fields["senderPolicyDigest"] != mobile_hash
            || fields["receiverPolicyDigest"] != authorization_digest(own)
            || fields["senderUseId"] != use_session.session_id
            || fields["senderUsePublicKey"] != use_session.public_key
            || fields["senderUsePolicyDigest"] != use_hash
        {
            return Err(AccessError::WrongCommunity);
        }
        for field in ["channelId", "senderConnectionId", "receiverConnectionId"] {
            id(&fields[field])?;
        }
        for field in ["receiverBootId", "receiverInstance"] {
            lower_hex(&fields[field], 32)?;
        }
        if fields["receiverBootId"] == fields["receiverInstance"]
            || fields["senderConnectionId"] == fields["receiverConnectionId"]
        {
            return Err(AccessError::Malformed);
        }
        ephemeral(fields)?;
        let bytes = transcript_bytes(fields, MOBILE_FIELDS)?;
        let hash = crate::sha256(&[MOBILE_TRANSCRIPT_DOMAIN, &bytes].concat());
        Ok([MOBILE_HOST_PROOF_DOMAIN, &hash].concat())
    }
}

fn verified_reply(
    authority: &Authority,
    envelope: &Envelope,
    request_id: Option<&str>,
    now: u64,
    future: u64,
) -> Result<Reply, AccessError> {
    if now > 9_007_199_254_680_991 {
        return Err(AccessError::Malformed);
    }
    let reply = Reply::verify(envelope, authority, request_id, now)?;
    if reply.issued_at < now.saturating_sub(SKEW_MS) || reply.issued_at > now + future {
        return Err(AccessError::Expired);
    }
    Ok(reply)
}

fn text(value: &Value) -> Result<&str, AccessError> {
    value.as_str().ok_or(AccessError::Malformed)
}

fn nonce(value: &Value) -> Result<[u8; 32], AccessError> {
    unb64(text(value)?, 43)?
        .try_into()
        .map_err(|_| AccessError::Malformed)
}

fn lower_hex(value: &Value, length: usize) -> Result<(), AccessError> {
    let text = text(value)?;
    if text.len() != length
        || !text
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(AccessError::Malformed);
    }
    Ok(())
}

fn ephemeral(fields: &serde_json::Map<String, Value>) -> Result<(), AccessError> {
    if key_text(&fields["senderEphemeral"])? == key_text(&fields["receiverEphemeral"])?
        || nonce(&fields["senderNonce"])? == nonce(&fields["receiverNonce"])?
    {
        return Err(AccessError::Malformed);
    }
    Ok(())
}

fn json_bytes(value: &Value) -> Result<Vec<u8>, AccessError> {
    serde_json::to_vec(value).map_err(|_| AccessError::Malformed)
}

fn transcript_bytes(
    object: &serde_json::Map<String, Value>,
    order: &[&str],
) -> Result<Vec<u8>, AccessError> {
    json_bytes(&Value::Array(
        order.iter().map(|name| object[*name].clone()).collect(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use p256::ecdsa::signature::Signer as _;
    use p256::ecdsa::{Signature, SigningKey};

    pub(super) fn fixture() -> Value {
        serde_json::from_str(include_str!(
            "../../../native/computer-use/Tests/ControlContract/community-component-golden.json"
        ))
        .unwrap()
    }

    pub(super) fn sign_request(purpose: &str, payload: Value) -> Value {
        json!({"operation":"community-component-sign","purpose":purpose,"payload":payload})
    }

    fn fixture_authority(fixture: &Value) -> Authority {
        Authority::new(
            "https://fixture.workers.dev",
            text(&fixture["issuerPublicKey"]).unwrap(),
            text(&fixture["profileId"]).unwrap(),
        )
        .unwrap()
    }

    fn fixture_lease(
        fixture: &Value,
        authority: &Authority,
        label: &str,
        now: u64,
    ) -> ComponentLease {
        ComponentLease::verify(
            authority,
            &Envelope::from_value(&fixture[label]["envelope"]).unwrap(),
            Some(text(&fixture[label]["requestId"]).unwrap()),
            text(&fixture["transcript"][format!("{label}DeviceId")]).unwrap(),
            now,
        )
        .unwrap()
    }

    #[test]
    fn desktop_proofs_match_swift_and_bun_issuer_vectors() {
        let fixture = fixture();
        let authority = fixture_authority(&fixture);
        let now = integer(&fixture["now"]).unwrap();
        let transcript = &fixture["transcript"];
        for (role, peer, message, signature) in [
            ("sender", "receiver", "expectedSenderMessage", "senderProof"),
            (
                "receiver",
                "sender",
                "expectedReceiverMessage",
                "receiverProof",
            ),
        ] {
            let lease = fixture_lease(&fixture, &authority, role, now);
            let value = sign_request(
                text(&transcript["purpose"]).unwrap(),
                json!({
                    "kind":"handshake","role":role,"transcript":transcript,
                    "ownAuthorization":fixture[role]["envelope"],"peerAuthorization":fixture[peer]["envelope"],
                }),
            );
            let request = ComponentSignRequest::parse(&value).unwrap();
            let (bytes, payload) = request.bytes(&authority, &lease, now).unwrap();
            assert_eq!(b64(&bytes), fixture[message]);
            assert!(payload.is_none());
            let key = crate::value::key(lease.0.control_key.as_deref().unwrap()).unwrap();
            assert!(crate::access::verify(
                &key,
                &bytes,
                &unb64(text(&fixture[signature]).unwrap(), 86).unwrap()
            ));
            assert!(request
                .bytes(&authority, &lease, lease.0.expires_at)
                .is_err());
            let mut different = value.clone();
            different["payload"]["transcript"]["senderCertificateHash"] = json!("a".repeat(64));
            assert!(ComponentSignRequest::parse(&different)
                .unwrap()
                .bytes(&authority, &lease, now)
                .is_err());
        }
    }

    #[test]
    fn access_constructs_canonical_bytes_and_refuses_extra_or_foreign_scope() {
        let fixture = fixture();
        let authority = fixture_authority(&fixture);
        let now = integer(&fixture["now"]).unwrap();
        let own = fixture_lease(&fixture, &authority, "sender", now);
        let nonce = b64(&[9; 32]);
        let id = &fixture["sender"]["requestId"];
        let value = sign_request(
            "agent",
            json!({"kind":"access","request":{
                "operation":"component-directory","requestId":id,"actor":own.0.enrollment_id,"observedAt":now,
                "nonce":nonce,"args":[own.0.community_id],
            }}),
        );
        let request = ComponentSignRequest::parse(&value).unwrap();
        let expected = serde_json::to_vec(&json!([
            2,
            "component-directory",
            id,
            now,
            nonce,
            own.0.enrollment_id,
            [own.0.community_id]
        ]))
        .unwrap();
        assert_eq!(
            request.bytes(&authority, &own, now).unwrap(),
            ([REQUEST_DOMAIN, &expected].concat(), Some(b64(&expected)))
        );
        for (field, value_override) in [
            ("operation", json!("approve-management")),
            (
                "actor",
                fixture["transcript"]["receiverEnrollmentId"].clone(),
            ),
            ("args", json!([own.0.community_id, "agent"])),
            ("observedAt", json!(now + SKEW_MS + 1)),
        ] {
            let mut changed = value.clone();
            changed["payload"]["request"][field] = value_override;
            assert!(ComponentSignRequest::parse(&changed)
                .unwrap()
                .bytes(&authority, &own, now)
                .is_err());
        }
        assert!(ComponentSignRequest::parse(&sign_request(
            "screen",
            json!({"kind":"access","request":{}})
        ))
        .is_err());
    }

    #[test]
    fn a_recovered_expired_binding_can_only_refresh_status() {
        let fixture = fixture();
        let authority = fixture_authority(&fixture);
        let initially = integer(&fixture["now"]).unwrap();
        let initial = fixture_lease(&fixture, &authority, "sender", initially);
        let now = initial.0.expires_at + 120_000;
        let lease = ComponentLease::recover_approved_binding(
            &authority,
            &initial.0.envelope,
            &initial.0.device_id,
            now,
        )
        .unwrap();
        let mut value = sign_request(
            "agent",
            json!({"kind":"access","request":{
                "operation":"component-status","requestId":fixture["sender"]["requestId"],
                "actor":lease.0.enrollment_id,"observedAt":now,"nonce":b64(&[7;32]),"args":[lease.0.community_id],
            }}),
        );
        assert!(ComponentSignRequest::parse(&value)
            .unwrap()
            .bytes(&authority, &lease, now)
            .is_ok());
        value["payload"]["request"]["operation"] = json!("component-directory");
        assert!(ComponentSignRequest::parse(&value)
            .unwrap()
            .bytes(&authority, &lease, now)
            .is_err());
    }

    pub(super) fn signed_reply(key: &SigningKey, kind: &str, id: &str, now: u64, body: Value) -> Value {
        let bytes = serde_json::to_vec(&json!([2, kind, id, now, body])).unwrap();
        let signature: Signature = key.sign(&[crate::access::RESPONSE_DOMAIN, &bytes].concat());
        json!({"payload":b64(&bytes),"signature":b64(&signature.to_bytes())})
    }

    pub(super) fn test_signing_key(value: u8) -> SigningKey {
        SigningKey::from_bytes((&[value; 32]).into()).unwrap()
    }

    pub(super) fn issuer_body(fixture: &Value, label: &str) -> Value {
        let payload = unb64(
            text(&fixture[label]["envelope"]["payload"]).unwrap(),
            65_536,
        )
        .unwrap();
        serde_json::from_slice::<Value>(&payload).unwrap()[4].clone()
    }

    #[test]
    fn relay_and_mobile_host_proofs_require_the_current_issuer_and_component_key() {
        let fixture = fixture();
        let now = integer(&fixture["now"]).unwrap();
        let issuer = test_signing_key(13);
        let authority = Authority::new(
            "https://fixture.workers.dev",
            &b64(issuer.verifying_key().to_encoded_point(false).as_bytes()),
            text(&fixture["profileId"]).unwrap(),
        )
        .unwrap();
        let reply_id = text(&fixture["sender"]["requestId"]).unwrap();
        let mut binding = issuer_body(&fixture, "receiver");
        let control = test_signing_key(14);
        binding["controlKey"] = json!(b64(control
            .verifying_key()
            .to_encoded_point(false)
            .as_bytes()));
        let own_envelope = signed_reply(&issuer, "authorization", reply_id, now, binding.clone());
        let own = ComponentLease::verify(
            &authority,
            &Envelope::from_value(&own_envelope).unwrap(),
            Some(reply_id),
            text(&binding["deviceId"]).unwrap(),
            now,
        )
        .unwrap();
        let challenge = b64(&[2; 32]);
        let connection = text(&fixture["transcript"]["senderDeviceId"]).unwrap();
        let make_ticket = |revision: u64| {
            signed_reply(
                &issuer,
                "ticket",
                reply_id,
                now,
                json!({
                    "version":1,"ticketId":reply_id,"communityId":own.0.community_id,"enrollmentId":own.0.enrollment_id,
                    "deviceId":own.0.device_id,"deviceKind":"desktop","connectionId":connection,"publicKey":own.0.control_key,
                    "purpose":"agent","role":"client","sessionId":null,"revision":revision,"issuedAt":now,
                    "expiresAt":now+20_000,"leaseExpiresAt":now+60_000,
                }),
            )
        };
        let value = sign_request(
            "agent",
            json!({"kind":"relay-bind","ticket":make_ticket(own.0.revision),"challenge":challenge}),
        );
        let request = ComponentSignRequest::parse(&value).unwrap();
        let expected = serde_json::to_vec(&json!([
            "agentstoz.relay.bind/v2",
            reply_id,
            connection,
            challenge
        ]))
        .unwrap();
        assert_eq!(
            request.bytes(&authority, &own, now).unwrap(),
            (expected.clone(), None)
        );

        struct TestSigner(SigningKey);
        impl Signer for TestSigner {
            fn public_key(&self) -> [u8; 65] {
                self.0
                    .verifying_key()
                    .to_encoded_point(false)
                    .as_bytes()
                    .try_into()
                    .unwrap()
            }
            fn sign(&self, bytes: &[u8]) -> Result<[u8; 64], AccessError> {
                let signature: Signature = self.0.sign(bytes);
                Ok(signature.to_bytes().into())
            }
        }
        let signed = request
            .sign(&authority, &own, &TestSigner(control), now)
            .unwrap();
        assert!(crate::access::verify(
            &crate::value::key(text(&signed["publicKey"]).unwrap()).unwrap(),
            &expected,
            &unb64(text(&signed["signature"]).unwrap(), 86).unwrap()
        ));
        assert!(request
            .sign(&authority, &own, &TestSigner(test_signing_key(15)), now)
            .is_err());
        let stale = sign_request(
            "agent",
            json!({"kind":"relay-bind","ticket":make_ticket(own.0.revision+1),"challenge":challenge}),
        );
        assert!(ComponentSignRequest::parse(&stale)
            .unwrap()
            .bytes(&authority, &own, now)
            .is_err());

        let mut controller = issuer_body(&fixture, "sender");
        controller["deviceKind"] = json!("mobile");
        controller["controlKey"] = Value::Null;
        controller["agentDeviceId"] = Value::Null;
        controller["capabilities"] = json!(["agent.communicate"]);
        let mobile_envelope = signed_reply(&issuer, "authorization", reply_id, now, controller);
        let mobile = verified_reply(
            &authority,
            &Envelope::from_value(&mobile_envelope).unwrap(),
            None,
            now,
            MOBILE_FUTURE_MS,
        )
        .unwrap()
        .authorization(&authority, now)
        .unwrap();
        let use_id = text(&fixture["transcript"]["receiverDeviceId"]).unwrap();
        let use_key = b64(test_signing_key(16)
            .verifying_key()
            .to_encoded_point(false)
            .as_bytes());
        let session_envelope = signed_reply(
            &issuer,
            "session",
            reply_id,
            now,
            json!({
                "version":1,"communityId":own.0.community_id,"enrollmentId":mobile.enrollment_id,
                "sessionId":use_id,"publicKey":use_key,"capabilities":["agent.communicate"],"revision":mobile.revision,
                "sequence":1,"lastHumanAt":now-1,"idleExpiresAt":now+1_000,"issuedAt":now,"expiresAt":now+1_000,
            }),
        );
        let use_hash_data = serde_json::to_vec(&json!([
            1,
            authority.origin,
            b64(authority.issuer.to_encoded_point(false).as_bytes()),
            own.0.profile_id,
            own.0.community_id,
            mobile.enrollment_id,
            mobile.device_id,
            mobile.revision,
            mobile.key_epoch,
            use_id,
            use_key,
            ["agent.communicate"],
            MOBILE_IDLE_LIMIT_MS
        ]))
        .unwrap();
        let use_hash = hex(&crate::sha256(
            &[MOBILE_USE_POLICY_DOMAIN, &use_hash_data].concat(),
        ));
        let source = &fixture["transcript"];
        let transcript = json!({
            "version":2,"purpose":"mobile-agent","profileId":own.0.profile_id,"communityId":own.0.community_id,
            "channelId":reply_id,"senderKind":"mobile","receiverKind":"desktop",
            "senderDeviceId":mobile.device_id,"receiverDeviceId":own.0.device_id,
            "senderEnrollmentId":mobile.enrollment_id,"receiverEnrollmentId":own.0.enrollment_id,
            "senderPolicyDigest":authorization_digest(&mobile),"receiverPolicyDigest":authorization_digest(&own.0),
            "senderUseId":use_id,"senderUsePublicKey":use_key,"senderUsePolicyDigest":use_hash,
            "senderConnectionId":connection,"receiverConnectionId":use_id,"receiverBootId":"1".repeat(32),
            "receiverInstance":"2".repeat(32),"senderEphemeral":source["senderEphemeral"],
            "receiverEphemeral":source["receiverEphemeral"],"senderNonce":source["senderNonce"],"receiverNonce":source["receiverNonce"],
        });
        let mut request = sign_request(
            "mobile-agent",
            json!({"kind":"mobile-host-handshake","transcript":transcript,
            "ownAuthorization":own_envelope,"controllerAuthorization":mobile_envelope,"controllerUseSession":session_envelope}),
        );
        let bytes = ComponentSignRequest::parse(&request)
            .unwrap()
            .bytes(&authority, &own, now)
            .unwrap()
            .0;
        assert!(bytes.starts_with(b"agentstoz.community-mobile-control/proof/v2\0host\0"));
        let mut reflected = request.clone();
        reflected["payload"]["transcript"]["receiverConnectionId"] =
            reflected["payload"]["transcript"]["senderConnectionId"].clone();
        assert!(ComponentSignRequest::parse(&reflected)
            .unwrap()
            .bytes(&authority, &own, now)
            .is_err());
        request["payload"]["transcript"]["senderUsePolicyDigest"] = json!("0".repeat(64));
        assert!(ComponentSignRequest::parse(&request)
            .unwrap()
            .bytes(&authority, &own, now)
            .is_err());
    }
}
