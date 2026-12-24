//! Bounded, request-correlated frames for one exchange with the Windows authority.
use serde_json::{json, Value};

use crate::value::{is_id, object};

pub const MAX_SERVICE_FRAME: usize = 16_384;

fn encode(value: Value) -> Option<Vec<u8>> {
    let bytes = serde_json::to_vec(&value).ok()?;
    (bytes.len() <= MAX_SERVICE_FRAME).then_some(bytes)
}

fn decode(bytes: &[u8]) -> Option<Value> {
    if !(2..=MAX_SERVICE_FRAME).contains(&bytes.len()) {
        return None;
    }
    serde_json::from_slice(bytes).ok()
}

pub fn encode_service_request(id: &str, request: Value) -> Option<Vec<u8>> {
    if !is_id(id) || !request.is_object() {
        return None;
    }
    encode(json!({"version":1,"id":id,"request":request}))
}

pub fn decode_service_response(id: &str, bytes: &[u8]) -> Option<Value> {
    let mut value = decode(bytes)?;
    let frame = object(&value, &["version", "id", "response"]).ok()?;
    if !is_id(id) || frame["version"] != 1 || frame["id"] != id || !frame["response"].is_object() {
        return None;
    }
    value.as_object_mut()?.remove("response")
}

#[cfg(any(windows, test))]
pub(super) fn service_reply(
    body: &[u8],
    dispatch: impl FnOnce(&Value) -> Value,
) -> Option<Vec<u8>> {
    let value = decode(body)?;
    let frame = object(&value, &["version", "id", "request"]).ok()?;
    let id = frame["id"].as_str().filter(|id| is_id(id))?;
    if frame["version"] != 1 || !frame["request"].is_object() {
        return None;
    }
    encode(json!({"version":1,"id":id,"response":dispatch(&frame["request"])}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_authority_frame_binds_one_response_and_rejects_extra_fields() {
        let id = "12345678-1234-1234-1234-123456789abc";
        let request = json!({"operation":"community-component-context"});
        let bytes = encode_service_request(id, request.clone()).unwrap();
        let response = service_reply(&bytes, |value| {
            assert_eq!(*value, request);
            json!({"success":true})
        })
        .unwrap();
        assert_eq!(
            decode_service_response(id, &response),
            Some(json!({"success":true}))
        );
        assert!(
            decode_service_response("12345678-1234-1234-1234-123456789abd", &response).is_none()
        );
        let extra = json!({"version":1,"id":id,"request":request,"extra":true});
        let bytes = serde_json::to_vec(&extra).unwrap();
        assert!(service_reply(&bytes, |_| panic!("invalid frame reached the authority")).is_none());
        assert!(encode_service_request(id, json!({"arg":"a".repeat(MAX_SERVICE_FRAME)})).is_none());
    }
}
