//! Wire value rules shared by the access, relay and handshake code (`AccessValue`, `CommunityValue.base64`,
//! `CommunityAccessName` in ScreenControlCore; `b64`, `uuid`, `integer`, `name` in cloud/screen-community).

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use p256::ecdsa::VerifyingKey;
use serde_json::{Map, Value};

use crate::access::AccessError;

/// Unpadded base64url, the only encoding the issuer and the Mac accept.
pub fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

/// Strict decode: non-empty, at most `max` characters, canonical (re-encodes to the same text).
pub fn unb64(value: &str, max: usize) -> Result<Vec<u8>, AccessError> {
    if value.is_empty() || value.len() > max || !value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        return Err(AccessError::Malformed);
    }
    let bytes = URL_SAFE_NO_PAD.decode(value).map_err(|_| AccessError::Malformed)?;
    if b64(&bytes) != value {
        return Err(AccessError::Malformed);
    }
    Ok(bytes)
}

/// A lowercase canonical UUID string.
pub fn is_id(value: &str) -> bool {
    let b = value.as_bytes();
    b.len() == 36
        && b.iter().enumerate().all(|(i, &c)| match i {
            8 | 13 | 18 | 23 => c == b'-',
            _ => c.is_ascii_digit() || (b'a'..=b'f').contains(&c),
        })
}

pub fn id(value: &Value) -> Result<String, AccessError> {
    match value.as_str() {
        Some(s) if is_id(s) => Ok(s.to_owned()),
        _ => Err(AccessError::Malformed),
    }
}

/// A non-negative JSON safe integer (never a boolean or fraction).
pub fn integer(value: &Value) -> Result<u64, AccessError> {
    match value.as_u64() {
        Some(n) if n <= 9_007_199_254_740_991 => Ok(n),
        _ => Err(AccessError::Malformed),
    }
}

/// An uncompressed P-256 public key in base64url (65 bytes, 0x04 prefix, on the curve).
pub fn key(value: &str) -> Result<VerifyingKey, AccessError> {
    let bytes = unb64(value, 87)?;
    if bytes.len() != 65 || bytes[0] != 4 {
        return Err(AccessError::Malformed);
    }
    VerifyingKey::from_sec1_bytes(&bytes).map_err(|_| AccessError::Malformed)
}

pub fn key_text(value: &Value) -> Result<String, AccessError> {
    let text = value.as_str().ok_or(AccessError::Malformed)?;
    key(text)?;
    Ok(text.to_owned())
}

/// An object with exactly these keys.
pub fn object<'a>(value: &'a Value, keys: &[&str]) -> Result<&'a Map<String, Value>, AccessError> {
    let map = value.as_object().ok_or(AccessError::Malformed)?;
    if map.len() != keys.len() || !keys.iter().all(|k| map.contains_key(*k)) {
        return Err(AccessError::Malformed);
    }
    Ok(map)
}

/// Unicode general category Cf (format), which `CommunityAccessName` refuses alongside Cc.
pub(crate) fn is_format(c: char) -> bool {
    matches!(c as u32,
        0x00AD | 0x0600..=0x0605 | 0x061C | 0x06DD | 0x070F | 0x0890..=0x0891 | 0x08E2 | 0x180E | 0x200B..=0x200F
        | 0x202A..=0x202E | 0x2060..=0x2064 | 0x2066..=0x206F | 0xFEFF | 0xFFF9..=0xFFFB | 0x110BD | 0x110CD
        | 0x13430..=0x1343F | 0x1BCA0..=0x1BCA3 | 0x1D173..=0x1D17A | 0xE0001 | 0xE0020..=0xE007F)
}

/// A device name: trimmed, 1–120 UTF-8 bytes, no control or format characters.
pub fn is_name(value: &str) -> bool {
    !value.is_empty() && value.len() <= 120 && value == value.trim() && !value.chars().any(|c| c.is_control() || is_format(c))
}

pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut out = [0u8; N];
    getrandom::getrandom(&mut out).expect("the OS random source is available");
    out
}

/// A random (version 4) lowercase UUID, as `UUID().uuidString.lowercased()`.
pub fn new_id() -> String {
    let mut b = random_bytes::<16>();
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_is_strict_and_canonical() {
        assert_eq!(b64(&[0xfb, 0xff]), "-_8");
        assert_eq!(unb64("-_8", 10).unwrap(), vec![0xfb, 0xff]);
        assert!(unb64("-_9", 10).is_err(), "non-canonical trailing bits");
        assert!(unb64("+/8", 10).is_err());
        assert!(unb64("-_8=", 10).is_err());
        assert!(unb64("", 10).is_err());
        assert!(unb64("AAAA", 3).is_err());
    }

    #[test]
    fn ids_names_and_integers_follow_the_issuer() {
        assert!(is_id("11111111-1111-4111-8111-111111111111"));
        assert!(!is_id("11111111-1111-4111-8111-11111111111A"));
        assert!(is_id(&new_id()));
        assert!(is_name("2호 Windows"));
        assert!(!is_name(" 2호"));
        assert!(!is_name("a\u{200B}b"));
        assert!(!is_name(&"가".repeat(41)));
        assert_eq!(integer(&Value::from(5)).unwrap(), 5);
        assert!(integer(&Value::from(-1)).is_err());
        assert!(integer(&Value::from(1.5)).is_err());
        assert!(integer(&Value::Bool(true)).is_err());
    }
}
