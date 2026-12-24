//! The community relay (`wss://{origin}/relay`): bind proof, JSON messages and the 34-byte fragment header
//! that carries native frames below the relay's size limit (CommunityRelayTransport.swift, relayHub.ts).
//! Fragments are routing only. The protocol 6 handshake and SecureChannel records authenticate every frame.

use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::access::{AccessError, RelayTicket, Signer};
use crate::value::{b64, id, integer, is_id, object, unb64};

pub const CHUNK_SIZE: usize = 180_000;
pub const MAXIMUM_FRAME: usize = 8 * 1024 * 1024 + 25;
const HEADER: usize = 34;
/// The relay's per-message limit for the screen purpose (`MAX_SCREEN_BYTES`).
pub const MAX_MESSAGE: usize = 262_144;
pub const ASSEMBLY_TIMEOUT: Duration = Duration::from_secs(10);
/// A `forwarded` acknowledgement must arrive within this time or the stream ends (`unacknowledged`).
pub const ACK_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FrameError {
    Bad,
}

pub fn uuid_bytes(value: &str) -> Option<[u8; 16]> {
    if !is_id(value) {
        return None;
    }
    let hex: Vec<u8> = value.bytes().filter(|&b| b != b'-').collect();
    let mut out = [0u8; 16];
    for (i, pair) in hex.chunks(2).enumerate() {
        out[i] = u8::from_str_radix(std::str::from_utf8(pair).ok()?, 16).ok()?;
    }
    Some(out)
}

pub fn uuid_text(bytes: &[u8; 16]) -> String {
    let h: String = bytes.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..])
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fragment {
    pub channel: [u8; 16],
    pub sequence: u64,
    pub index: usize,
    pub count: usize,
    pub total: usize,
    pub payload: Vec<u8>,
    pub closed: bool,
}

impl Fragment {
    fn valid(&self) -> bool {
        if self.closed {
            return self.index == 0 && self.count == 0 && self.total == 0 && self.payload.is_empty();
        }
        self.total > 0
            && self.total <= MAXIMUM_FRAME
            && self.count == self.total.div_ceil(CHUNK_SIZE)
            && self.index < self.count
            && self.payload.len() == CHUNK_SIZE.min(self.total - self.index * CHUNK_SIZE)
    }

    /// 1 ‖ closed ‖ channel(16) ‖ sequence(8) ‖ index(2) ‖ count(2) ‖ total(4), big-endian, then the payload.
    pub fn encode(&self) -> Result<Vec<u8>, FrameError> {
        if !self.valid() {
            return Err(FrameError::Bad);
        }
        let mut out = Vec::with_capacity(HEADER + self.payload.len());
        out.extend_from_slice(&[1, self.closed as u8]);
        out.extend_from_slice(&self.channel);
        out.extend_from_slice(&self.sequence.to_be_bytes());
        out.extend_from_slice(&(self.index as u16).to_be_bytes());
        out.extend_from_slice(&(self.count as u16).to_be_bytes());
        out.extend_from_slice(&(self.total as u32).to_be_bytes());
        out.extend_from_slice(&self.payload);
        Ok(out)
    }

    pub fn decode(raw: &[u8]) -> Result<Self, FrameError> {
        if raw.len() < HEADER || raw.len() > CHUNK_SIZE + HEADER || raw[0] != 1 || raw[1] > 1 {
            return Err(FrameError::Bad);
        }
        let number = |start: usize, len: usize| raw[start..start + len].iter().fold(0u64, |n, &b| (n << 8) | b as u64);
        let value = Fragment {
            channel: raw[2..18].try_into().unwrap(),
            sequence: number(18, 8),
            index: number(26, 2) as usize,
            count: number(28, 2) as usize,
            total: number(30, 4) as usize,
            payload: raw[HEADER..].to_vec(),
            closed: raw[1] == 1,
        };
        if !value.valid() {
            return Err(FrameError::Bad);
        }
        Ok(value)
    }

    /// One frame as its fragments, in order.
    pub fn split(channel: [u8; 16], sequence: u64, frame: &[u8]) -> Result<Vec<Vec<u8>>, FrameError> {
        if frame.is_empty() || frame.len() > MAXIMUM_FRAME {
            return Err(FrameError::Bad);
        }
        let count = frame.len().div_ceil(CHUNK_SIZE);
        frame
            .chunks(CHUNK_SIZE)
            .enumerate()
            .map(|(index, chunk)| {
                Fragment { channel, sequence, index, count, total: frame.len(), payload: chunk.to_vec(), closed: false }.encode()
            })
            .collect()
    }

    pub fn close(channel: [u8; 16]) -> Vec<u8> {
        Fragment { channel, sequence: 0, index: 0, count: 0, total: 0, payload: Vec::new(), closed: true }.encode().expect("a close fragment is valid")
    }
}

/// Reassembles one stream's frames strictly in sequence; any gap, repeat or stall is fatal to the stream.
#[derive(Default)]
pub struct Assembly {
    pub sequence: u64,
    data: Vec<u8>,
    next: usize,
    total: usize,
    count: usize,
    deadline: Option<Instant>,
}

impl Assembly {
    pub fn buffered_bytes(&self) -> usize {
        self.data.len()
    }

    pub fn append(&mut self, part: &Fragment, max_frame: usize, now: Instant) -> Result<Option<Vec<u8>>, FrameError> {
        if part.closed || part.sequence != self.sequence || part.total > max_frame || part.total > MAXIMUM_FRAME || self.deadline.is_some_and(|d| now >= d) {
            return Err(FrameError::Bad);
        }
        if self.next == 0 {
            if part.index != 0 {
                return Err(FrameError::Bad);
            }
            self.total = part.total;
            self.count = part.count;
            self.deadline = Some(now + ASSEMBLY_TIMEOUT);
        }
        if part.index != self.next || part.count != self.count || part.total != self.total {
            return Err(FrameError::Bad);
        }
        self.data.extend_from_slice(&part.payload);
        self.next += 1;
        if self.data.len() > self.total {
            return Err(FrameError::Bad);
        }
        if self.next != self.count {
            return Ok(None);
        }
        if self.data.len() != self.total || self.sequence == u64::MAX {
            return Err(FrameError::Bad);
        }
        let frame = std::mem::take(&mut self.data);
        self.next = 0;
        self.total = 0;
        self.count = 0;
        self.deadline = None;
        self.sequence += 1;
        Ok(Some(frame))
    }
}

/// The bytes a ticket's key signs to bind a socket: `JSON.stringify(["agentstoz.relay.bind/v2", ticketId, connectionId, challenge])`.
pub fn bind_proof_bytes(ticket: &RelayTicket, challenge: &str, now_ms: u64) -> Result<Vec<u8>, AccessError> {
    if ticket.expires_at <= now_ms {
        return Err(AccessError::Expired);
    }
    if unb64(challenge, 43)?.len() != 32 {
        return Err(AccessError::Malformed);
    }
    Ok(serde_json::to_vec(&json!(["agentstoz.relay.bind/v2", ticket.ticket_id, ticket.connection_id, challenge])).expect("strings serialize"))
}

pub fn bind_proof(ticket: &RelayTicket, challenge: &str, signer: &dyn Signer, now_ms: u64) -> Result<String, AccessError> {
    if b64(&signer.public_key()) != ticket.public_key {
        return Err(AccessError::WrongCommunity);
    }
    let bytes = bind_proof_bytes(ticket, challenge, now_ms)?;
    Ok(serde_json::to_string(&json!({"type": "proof", "signature": b64(&signer.sign(&bytes)?)})).expect("strings serialize"))
}

pub fn authorize_message(ticket: &RelayTicket) -> String {
    serde_json::to_string(&json!({"type": "authorize", "ticket": ticket.envelope.to_value()})).expect("strings serialize")
}

pub fn data_message(to: &str, message_id: &str, fragment: &[u8]) -> String {
    serde_json::to_string(&json!({"type": "data", "to": to, "id": message_id, "ciphertext": b64(fragment)})).expect("strings serialize")
}

/// What the relay sends. Every shape has an exact key set; anything else ends the socket.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RelayMessage {
    Challenge { ticket_id: String, connection_id: String, challenge: String },
    Ready { connection_id: String, lease_expires_at: u64 },
    Authorized { lease_expires_at: u64 },
    Forwarded { id: String, reachable: bool },
    PeerEnded { from: String, from_connection: String },
    Data { from: String, from_connection: String, id: String, fragment: Fragment },
}

impl RelayMessage {
    pub fn parse(text: &str) -> Result<Self, FrameError> {
        if text.len() > MAX_MESSAGE {
            return Err(FrameError::Bad);
        }
        let value: Value = serde_json::from_str(text).map_err(|_| FrameError::Bad)?;
        let bad = |_| FrameError::Bad;
        let s = |v: &Value| v.as_str().map(str::to_owned).ok_or(FrameError::Bad);
        Ok(match value.get("type").and_then(Value::as_str) {
            Some("challenge") => {
                let o = object(&value, &["type", "ticketId", "connectionId", "challenge"]).map_err(bad)?;
                RelayMessage::Challenge { ticket_id: s(&o["ticketId"])?, connection_id: s(&o["connectionId"])?, challenge: s(&o["challenge"])? }
            }
            Some("ready") => {
                let o = object(&value, &["type", "connectionId", "leaseExpiresAt"]).map_err(bad)?;
                RelayMessage::Ready { connection_id: s(&o["connectionId"])?, lease_expires_at: integer(&o["leaseExpiresAt"]).map_err(bad)? }
            }
            Some("authorized") => {
                let o = object(&value, &["type", "leaseExpiresAt"]).map_err(bad)?;
                RelayMessage::Authorized { lease_expires_at: integer(&o["leaseExpiresAt"]).map_err(bad)? }
            }
            Some("forwarded") => {
                let o = object(&value, &["type", "id", "reachable"]).map_err(bad)?;
                RelayMessage::Forwarded { id: id(&o["id"]).map_err(bad)?, reachable: o["reachable"].as_bool().ok_or(FrameError::Bad)? }
            }
            Some("peer-ended") => {
                let o = object(&value, &["type", "from", "fromConnection"]).map_err(bad)?;
                RelayMessage::PeerEnded { from: id(&o["from"]).map_err(bad)?, from_connection: id(&o["fromConnection"]).map_err(bad)? }
            }
            Some("data") => {
                let o = object(&value, &["type", "from", "fromConnection", "id", "ciphertext"]).map_err(bad)?;
                let raw = unb64(o["ciphertext"].as_str().ok_or(FrameError::Bad)?, 250_000).map_err(bad)?;
                RelayMessage::Data {
                    from: id(&o["from"]).map_err(bad)?,
                    from_connection: id(&o["fromConnection"]).map_err(bad)?,
                    id: id(&o["id"]).map_err(bad)?,
                    fragment: Fragment::decode(&raw)?,
                }
            }
            _ => return Err(FrameError::Bad),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CH: &str = "0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e";

    #[test]
    fn the_header_is_34_big_endian_bytes_with_the_channel_uuid_in_string_order() {
        let channel = uuid_bytes(CH).unwrap();
        assert_eq!(uuid_text(&channel), CH);
        let parts = Fragment::split(channel, 0x0102, b"abc").unwrap();
        assert_eq!(parts.len(), 1);
        let p = &parts[0];
        assert_eq!(&p[..2], &[1, 0]);
        assert_eq!(&p[2..18], &channel);
        assert_eq!(&p[18..26], &[0, 0, 0, 0, 0, 0, 1, 2]);
        assert_eq!(&p[26..34], &[0, 0, 0, 1, 0, 0, 0, 3]);
        assert_eq!(&p[34..], b"abc");
        assert_eq!(Fragment::decode(p).unwrap().payload, b"abc");
        let close = Fragment::close(channel);
        assert_eq!(close.len(), 34);
        assert!(Fragment::decode(&close).unwrap().closed);
    }

    #[test]
    fn large_frames_split_at_180000_and_reassemble_only_in_order() {
        let channel = uuid_bytes(CH).unwrap();
        let frame: Vec<u8> = (0..400_000u32).map(|i| i as u8).collect();
        let parts = Fragment::split(channel, 0, &frame).unwrap();
        assert_eq!(parts.iter().map(|p| p.len() - 34).collect::<Vec<_>>(), vec![180_000, 180_000, 40_000]);
        let now = Instant::now();
        let mut a = Assembly::default();
        assert_eq!(a.append(&Fragment::decode(&parts[0]).unwrap(), MAXIMUM_FRAME, now).unwrap(), None);
        assert_eq!(a.append(&Fragment::decode(&parts[1]).unwrap(), MAXIMUM_FRAME, now).unwrap(), None);
        assert_eq!(a.append(&Fragment::decode(&parts[2]).unwrap(), MAXIMUM_FRAME, now).unwrap(), Some(frame.clone()));
        assert_eq!(a.sequence, 1);

        let mut skipped = Assembly::default();
        assert!(skipped.append(&Fragment::decode(&parts[1]).unwrap(), MAXIMUM_FRAME, now).is_err());
        let mut late = Assembly::default();
        late.append(&Fragment::decode(&parts[0]).unwrap(), MAXIMUM_FRAME, now).unwrap();
        assert!(late.append(&Fragment::decode(&parts[1]).unwrap(), MAXIMUM_FRAME, now + ASSEMBLY_TIMEOUT).is_err());
        let mut small = Assembly::default();
        assert!(small.append(&Fragment::decode(&parts[0]).unwrap(), 16 * 1024, now).is_err(), "over the stream's max frame");
    }

    #[test]
    fn malformed_fragments_are_refused() {
        let channel = uuid_bytes(CH).unwrap();
        let mut p = Fragment::split(channel, 0, b"abc").unwrap().remove(0);
        p.push(0);
        assert!(Fragment::decode(&p).is_err(), "payload longer than total");
        let mut q = Fragment::split(channel, 0, b"abc").unwrap().remove(0);
        q[0] = 2;
        assert!(Fragment::decode(&q).is_err());
        assert!(Fragment::split(channel, 0, b"").is_err());
    }

    #[test]
    fn relay_messages_need_their_exact_keys() {
        assert_eq!(
            RelayMessage::parse(r#"{"type":"forwarded","id":"0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e","reachable":false}"#).unwrap(),
            RelayMessage::Forwarded { id: CH.into(), reachable: false }
        );
        assert!(RelayMessage::parse(r#"{"type":"forwarded","id":"0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e","reachable":false,"x":1}"#).is_err());
        assert!(RelayMessage::parse(r#"{"type":"ready","connectionId":"a","leaseExpiresAt":-1}"#).is_err());
        let frag = b64(&Fragment::close(uuid_bytes(CH).unwrap()));
        let data = format!(r#"{{"type":"data","from":"{CH}","fromConnection":"{CH}","id":"{CH}","ciphertext":"{frag}"}}"#);
        assert!(matches!(RelayMessage::parse(&data).unwrap(), RelayMessage::Data { fragment, .. } if fragment.closed));
    }
}
