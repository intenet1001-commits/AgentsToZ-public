//! Local enrollment consent bytes and signature verification. Consumers supply verified current
//! enrollment data and enforce idempotence before applying any change.

use crate::access::{verify as verify_signature, AccessError, Envelope};
use crate::value::{id, integer, key, unb64};
use serde_json::{json, Value};

const DOMAIN: &[u8] = b"agentstoz.community-local-consent/v1\0";
const MAXIMUM_ENCODED_PAYLOAD: usize = 1366; // ceil(1024 * 4 / 3)
const MAXIMUM_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
const ITEMS: &[&str] = &[
    "agent-dialogue.ops-receive",
    "agent.instructions",
    "agent.instructions.english-translation",
    "agent.mcp.agy",
    "agent.mcp.claude",
    "agent.mcp.codex",
    "agent.mcp.hermes",
    "community.enroll",
    "computer-use.receive",
    "computer-use.standing",
    "screen.desktop-trust",
    "screen.trusted-receive",
    "teams.receive",
];

#[derive(Debug, PartialEq, Eq)]
pub struct Body {
    pub consent_id: String,
    pub community_id: String,
    pub profile_id: String,
    pub device_id: String,
    pub plan_digest: String,
    pub key_epoch: u64,
    pub items: Vec<String>,
    pub issued_at: u64,
}

/// Values from the current, verified local enrollment and a trusted local clock.
pub struct Binding<'a> {
    pub community_id: &'a str,
    pub profile_id: &'a str,
    pub device_id: &'a str,
    pub plan_digest: &'a str,
    pub key_epoch: u64,
    pub biometric_public_key: &'a str,
    pub earliest_issued_at: u64,
    pub now: u64,
}

fn parse(value: &Value) -> Result<Body, AccessError> {
    let tuple = value.as_array().ok_or(AccessError::Malformed)?;
    let [version, consent_id, community_id, profile_id, device_id, plan_digest, key_epoch, items, issued_at] = tuple.as_slice() else {
        return Err(AccessError::Malformed);
    };
    let plan_digest = plan_digest.as_str().ok_or(AccessError::Malformed)?;
    let key_epoch = integer(key_epoch)?;
    let issued_at = integer(issued_at)?;
    let raw_items = items.as_array().ok_or(AccessError::Malformed)?;
    if integer(version)? != 1 || key_epoch == 0 || issued_at == 0
        || plan_digest.len() != 64
        || !plan_digest.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
        || raw_items.is_empty() || raw_items.len() > ITEMS.len()
    {
        return Err(AccessError::Malformed);
    }
    let items: Vec<&str> = raw_items.iter().map(|item| item.as_str().ok_or(AccessError::Malformed))
        .collect::<Result<_, _>>()?;
    if items.iter().any(|item| !ITEMS.contains(item))
        || items.windows(2).any(|pair| pair[0] >= pair[1])
        || (items.contains(&"agent.instructions.english-translation") && !items.contains(&"agent.instructions"))
    {
        return Err(AccessError::Malformed);
    }
    Ok(Body {
        consent_id: id(consent_id)?,
        community_id: id(community_id)?,
        profile_id: id(profile_id)?,
        device_id: id(device_id)?,
        plan_digest: plan_digest.to_owned(),
        key_epoch,
        items: items.into_iter().map(str::to_owned).collect(),
        issued_at,
    })
}

/// The item order must match the canonical order in the contract.
pub fn payload(body: &Body) -> Result<Vec<u8>, AccessError> {
    let tuple = json!([
        1, body.consent_id, body.community_id, body.profile_id, body.device_id,
        body.plan_digest, body.key_epoch, body.items, body.issued_at,
    ]);
    parse(&tuple)?;
    serde_json::to_vec(&tuple).map_err(|_| AccessError::Malformed)
}

pub fn signing_bytes(payload: &[u8]) -> Vec<u8> {
    [DOMAIN, payload].concat()
}

pub fn verify(envelope: &Value, expected: &Binding<'_>) -> Result<Body, AccessError> {
    let envelope = Envelope::from_value(envelope)?;
    let bytes = unb64(&envelope.payload, MAXIMUM_ENCODED_PAYLOAD)?;
    let signature = unb64(&envelope.signature, 86)?;
    if bytes.len() > 1024 || signature.len() != 64 {
        return Err(AccessError::Malformed);
    }
    let body = parse(&serde_json::from_slice(&bytes).map_err(|_| AccessError::Malformed)?)?;
    if payload(&body)? != bytes {
        return Err(AccessError::Malformed);
    }
    if body.community_id != expected.community_id || body.profile_id != expected.profile_id
        || body.device_id != expected.device_id || body.plan_digest != expected.plan_digest
        || body.key_epoch != expected.key_epoch
    {
        return Err(AccessError::WrongCommunity);
    }
    if expected.earliest_issued_at == 0 || expected.now > MAXIMUM_SAFE_INTEGER
        || body.issued_at < expected.earliest_issued_at || body.issued_at > expected.now
    {
        return Err(AccessError::Expired);
    }
    let public_key = key(expected.biometric_public_key)?;
    if !verify_signature(&public_key, &signing_bytes(&bytes), &signature) {
        return Err(AccessError::InvalidSignature);
    }
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::value::b64;

    #[test]
    fn common_golden() {
        let golden: Value = serde_json::from_str(include_str!("../../../tests/fixtures/community-local-consent-golden.json")).unwrap();
        let valid = &golden["valid"];
        let current = binding(&golden["binding"]);
        let body = verify(valid, &current).unwrap();
        let payload = payload(&body).unwrap();
        assert_eq!(std::str::from_utf8(&payload).unwrap(), golden["canonicalPayload"].as_str().unwrap());
        assert_eq!(b64(&signing_bytes(&payload)), golden["signingBytes"].as_str().unwrap());

        for row in golden["invalid"].as_array().unwrap() {
            assert!(verify(&row["envelope"], &current).is_err(), "{}", row["name"]);
        }
        for row in golden["wrongBindings"].as_array().unwrap() {
            assert!(verify(valid, &binding(&row["binding"])).is_err(), "{}", row["name"]);
        }
    }

    fn binding(value: &Value) -> Binding<'_> {
        Binding {
            community_id: value["communityId"].as_str().unwrap(),
            profile_id: value["profileId"].as_str().unwrap(),
            device_id: value["deviceId"].as_str().unwrap(),
            plan_digest: value["planDigest"].as_str().unwrap(),
            key_epoch: value["keyEpoch"].as_u64().unwrap(),
            biometric_public_key: value["biometricPublicKey"].as_str().unwrap(),
            earliest_issued_at: value["earliestIssuedAt"].as_u64().unwrap(),
            now: value["now"].as_u64().unwrap(),
        }
    }
}
