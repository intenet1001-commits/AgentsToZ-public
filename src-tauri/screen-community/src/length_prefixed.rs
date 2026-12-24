//! A 4-byte big-endian length before each field (`LengthPrefixed` in Encoding.swift).

use crate::WireError;

pub const MAX_FIELD: usize = 1 << 20;

pub fn encode<F: AsRef<[u8]>>(fields: &[F]) -> Vec<u8> {
    let mut out = Vec::with_capacity(fields.iter().map(|f| f.as_ref().len() + 4).sum());
    for field in fields {
        let field = field.as_ref();
        out.extend_from_slice(&(field.len() as u32).to_be_bytes());
        out.extend_from_slice(field);
    }
    out
}

/// Decodes exactly `count` fields; anything short, long or trailing is malformed.
pub fn decode(data: &[u8], count: usize) -> Result<Vec<Vec<u8>>, WireError> {
    let mut fields = Vec::with_capacity(count);
    let mut index = 0;
    while index < data.len() {
        if fields.len() >= count || data.len() - index < 4 {
            return Err(WireError::Malformed);
        }
        let length = u32::from_be_bytes(data[index..index + 4].try_into().unwrap()) as usize;
        index += 4;
        if length > MAX_FIELD || data.len() - index < length {
            return Err(WireError::Malformed);
        }
        fields.push(data[index..index + length].to_vec());
        index += length;
    }
    if fields.len() != count {
        return Err(WireError::Malformed);
    }
    Ok(fields)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_and_rejects_wrong_counts_and_trailing_bytes() {
        let bytes = encode(&[b"ab".as_slice(), b"", b"c"]);
        assert_eq!(bytes, [0, 0, 0, 2, b'a', b'b', 0, 0, 0, 0, 0, 0, 0, 1, b'c']);
        assert_eq!(decode(&bytes, 3).unwrap(), vec![b"ab".to_vec(), vec![], b"c".to_vec()]);
        assert_eq!(decode(&bytes, 2), Err(WireError::Malformed));
        assert_eq!(decode(&bytes, 4), Err(WireError::Malformed));
        assert_eq!(decode(&bytes[..bytes.len() - 1], 3), Err(WireError::Malformed));
        let mut trailing = bytes.clone();
        trailing.push(0);
        assert_eq!(decode(&trailing, 3), Err(WireError::Malformed));
        assert_eq!(decode(&[], 0).unwrap(), Vec::<Vec<u8>>::new());
    }
}
