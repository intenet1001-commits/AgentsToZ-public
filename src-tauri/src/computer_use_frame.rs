//! Framing for the private Main/sidecar connection, independent of platform and policy.
#[cfg(any(target_os = "macos", target_os = "windows", test))]
use serde_json::{json, Value};

pub(crate) const MAX_REQUEST: usize = 16_384;
#[cfg(any(target_os = "macos", target_os = "windows", test))]
pub(crate) const MAX_RESPONSE: usize = 524_288;

#[cfg(any(target_os = "macos", target_os = "windows", test))]
pub(crate) fn valid_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(index, byte)| {
            if [8, 13, 18, 23].contains(&index) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

/// Why a request frame produced no reply frame. Either way the channel ends; the reason only feeds its log line.
#[cfg(any(target_os = "macos", target_os = "windows", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum NoReply {
    /// Not a version-1 envelope with exactly `version`, `id` (a UUID) and `request`. The dispatcher was not called.
    Malformed,
    /// The dispatcher answered, but the reply frame would exceed `MAX_RESPONSE`.
    TooLarge,
}

#[cfg(any(target_os = "macos", target_os = "windows", test))]
pub(crate) fn reply_checked(body: &[u8], invoke: impl FnOnce(Value) -> Value) -> Result<Vec<u8>, NoReply> {
    reply_checked_with_limit(body, MAX_REQUEST, invoke)
}

#[cfg(any(target_os = "macos", target_os = "windows", test))]
pub(crate) fn reply_checked_with_limit(
    body: &[u8], limit: usize, invoke: impl FnOnce(Value) -> Value,
) -> Result<Vec<u8>, NoReply> {
    if !(2..=limit).contains(&body.len()) {
        return Err(NoReply::Malformed);
    }
    let mut request: Value = serde_json::from_slice(body).map_err(|_| NoReply::Malformed)?;
    let object = request.as_object_mut().ok_or(NoReply::Malformed)?;
    if object.len() != 3 || object.get("version") != Some(&json!(1)) {
        return Err(NoReply::Malformed);
    }
    let value = object.remove("request").ok_or(NoReply::Malformed)?;
    #[cfg(target_os = "macos")]
    if crate::phone_invite::primary_operation(&value) && !crate::phone_invite::primary_frame_is_unambiguous(body) {
        return Err(NoReply::Malformed);
    }
    let id = object.get("id").and_then(Value::as_str).filter(|id| valid_id(id)).ok_or(NoReply::Malformed)?;
    // Encoding a `Value` cannot fail; if it ever did, that reply would be just as unsendable as an oversized one.
    let bytes = serde_json::to_vec(&json!({"version":1,"id":id,"response":invoke(value)})).map_err(|_| NoReply::TooLarge)?;
    if bytes.len() <= MAX_RESPONSE { Ok(bytes) } else { Err(NoReply::TooLarge) }
}

/// The Windows pipe only needs whether there is a reply; the macOS link logs why there is none (`reply_checked`).
#[cfg(any(target_os = "windows", test))]
pub(crate) fn reply(body: &[u8], invoke: impl FnOnce(Value) -> Value) -> Option<Vec<u8>> {
    reply_checked(body, invoke).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binds_the_response_to_the_exact_request_id() {
        let request = br#"{"version":1,"id":"12345678-1234-1234-1234-1234567890ab","request":{"operation":"community-component-context"}}"#;
        let bytes = reply(request, |request| json!({"observed":request["operation"]})).unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&bytes).unwrap(),
            json!({"version":1,"id":"12345678-1234-1234-1234-1234567890ab","response":{"observed":"community-component-context"}})
        );
    }

    #[test]
    fn malformed_and_oversized_frames_never_invoke_the_dispatcher() {
        let reject = |_| panic!("invalid request reached the dispatcher");
        for body in [
            br#"{"version":1,"id":"arbitrary","request":{}}"#.as_slice(),
            br#"{"version":1,"id":"12345678-1234-1234-1234-1234567890ab","other":{}}"#,
            &[b' '; MAX_REQUEST + 1],
        ] {
            assert!(reply(body, reject).is_none());
            assert_eq!(reply_checked(body, reject), Err(NoReply::Malformed));
        }
    }

    #[test]
    fn an_answer_too_large_to_send_is_told_apart_from_a_malformed_request() {
        let request = br#"{"version":1,"id":"12345678-1234-1234-1234-1234567890ab","request":{"operation":"status"}}"#;
        assert_eq!(reply_checked(request, |_| json!({"text": "x".repeat(MAX_RESPONSE)})), Err(NoReply::TooLarge));
        assert!(reply(request, |_| json!({"text": "x".repeat(MAX_RESPONSE)})).is_none());
        assert!(reply_checked(request, |_| json!({"success": true})).is_ok());
    }
}
