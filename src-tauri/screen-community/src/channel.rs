//! AES-256-GCM records, one key per direction (`SecureChannel` in SecureChannel.swift).
//!
//! Record: type(1) ‖ counter(8, big-endian) ‖ ciphertext ‖ tag(16). Nonce = 4 zero bytes ‖ counter.
//! Associated data = "agentstoz.screen-control/v<version> record" ‖ header. The receiver accepts exactly
//! the next counter and the first refusal closes the channel for good.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};

use crate::label;

pub const MAX_PAYLOAD: usize = 8 << 20;
const HEADER_SIZE: usize = 9;
const TAG_SIZE: usize = 16;
const MAX_RECORDS: u64 = 1 << 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecordType {
    Video = 1,
    Control = 2,
    Input = 3,
    Close = 4,
}

impl RecordType {
    fn from_byte(byte: u8) -> Option<Self> {
        match byte {
            1 => Some(Self::Video),
            2 => Some(Self::Control),
            3 => Some(Self::Input),
            4 => Some(Self::Close),
            _ => None,
        }
    }
}

/// Which end a channel belongs to. The Mac (receiver) sends video; the device (viewer) sends input.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Mac,
    Device,
}

impl Role {
    fn sends(self, t: RecordType) -> bool {
        match self {
            Role::Mac => matches!(t, RecordType::Video | RecordType::Control | RecordType::Close),
            Role::Device => matches!(t, RecordType::Input | RecordType::Control | RecordType::Close),
        }
    }
    fn receives(self, t: RecordType) -> bool {
        match self {
            Role::Mac => matches!(t, RecordType::Input | RecordType::Control | RecordType::Close),
            Role::Device => matches!(t, RecordType::Video | RecordType::Control | RecordType::Close),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChannelError {
    Malformed,
    OutOfOrder,
    AuthenticationFailed,
    Closed,
    LimitReached,
    TooLarge,
    WrongDirection,
}

pub struct SecureChannel {
    role: Role,
    send: Aes256Gcm,
    receive: Aes256Gcm,
    label: Vec<u8>,
    send_counter: u64,
    receive_counter: u64,
    failed: bool,
}

/// Shows only the role and counters; the keys never reach a log.
impl std::fmt::Debug for SecureChannel {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SecureChannel")
            .field("role", &self.role)
            .field("send_counter", &self.send_counter)
            .field("receive_counter", &self.receive_counter)
            .field("failed", &self.failed)
            .finish()
    }
}

fn nonce(counter: u64) -> [u8; 12] {
    let mut out = [0u8; 12];
    out[4..].copy_from_slice(&counter.to_be_bytes());
    out
}

impl SecureChannel {
    pub fn new(role: Role, send_key: &[u8; 32], receive_key: &[u8; 32], version: u16) -> Self {
        SecureChannel {
            role,
            send: Aes256Gcm::new(send_key.into()),
            receive: Aes256Gcm::new(receive_key.into()),
            label: format!("{} record", label(version)).into_bytes(),
            send_counter: 0,
            receive_counter: 0,
            failed: false,
        }
    }

    pub fn is_closed(&self) -> bool {
        self.failed
    }

    pub fn seal(&mut self, record_type: RecordType, payload: &[u8]) -> Result<Vec<u8>, ChannelError> {
        if self.failed {
            return Err(ChannelError::Closed);
        }
        if !self.role.sends(record_type) {
            return Err(ChannelError::WrongDirection);
        }
        if payload.len() > MAX_PAYLOAD {
            return Err(ChannelError::TooLarge);
        }
        if self.send_counter >= MAX_RECORDS {
            self.failed = true;
            return Err(ChannelError::LimitReached);
        }
        let mut header = Vec::with_capacity(HEADER_SIZE);
        header.push(record_type as u8);
        header.extend_from_slice(&self.send_counter.to_be_bytes());
        let aad = [self.label.as_slice(), header.as_slice()].concat();
        let sealed = self
            .send
            .encrypt(&Nonce::from(nonce(self.send_counter)), Payload { msg: payload, aad: &aad })
            .map_err(|_| ChannelError::Malformed)?;
        self.send_counter += 1;
        header.extend_from_slice(&sealed);
        Ok(header)
    }

    pub fn open(&mut self, record: &[u8]) -> Result<(RecordType, Vec<u8>), ChannelError> {
        if self.failed {
            return Err(ChannelError::Closed);
        }
        match self.open_record(record) {
            Ok(opened) => {
                self.receive_counter += 1;
                Ok(opened)
            }
            Err(error) => {
                self.failed = true;
                Err(error)
            }
        }
    }

    fn open_record(&self, bytes: &[u8]) -> Result<(RecordType, Vec<u8>), ChannelError> {
        if bytes.len() < HEADER_SIZE + TAG_SIZE || bytes.len() - HEADER_SIZE - TAG_SIZE > MAX_PAYLOAD {
            return Err(ChannelError::Malformed);
        }
        let record_type = RecordType::from_byte(bytes[0]).ok_or(ChannelError::Malformed)?;
        if !self.role.receives(record_type) {
            return Err(ChannelError::WrongDirection);
        }
        let counter = u64::from_be_bytes(bytes[1..HEADER_SIZE].try_into().unwrap());
        if counter != self.receive_counter || counter >= MAX_RECORDS {
            return Err(ChannelError::OutOfOrder);
        }
        let aad = [self.label.as_slice(), &bytes[..HEADER_SIZE]].concat();
        let payload = self
            .receive
            .decrypt(&Nonce::from(nonce(counter)), Payload { msg: &bytes[HEADER_SIZE..], aad: &aad })
            .map_err(|_| ChannelError::AuthenticationFailed)?;
        Ok((record_type, payload))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pair() -> (SecureChannel, SecureChannel) {
        let (a, b) = ([1u8; 32], [2u8; 32]);
        (SecureChannel::new(Role::Mac, &a, &b, 6), SecureChannel::new(Role::Device, &b, &a, 6))
    }

    #[test]
    fn records_flow_in_order_in_their_own_direction() {
        let (mut mac, mut device) = pair();
        let r0 = mac.seal(RecordType::Video, b"frame-0").unwrap();
        let r1 = mac.seal(RecordType::Control, b"ctl").unwrap();
        assert_eq!(device.open(&r0).unwrap(), (RecordType::Video, b"frame-0".to_vec()));
        assert_eq!(device.open(&r1).unwrap(), (RecordType::Control, b"ctl".to_vec()));
        assert_eq!(device.seal(RecordType::Video, b"x"), Err(ChannelError::WrongDirection));
        let input = device.seal(RecordType::Input, b"in").unwrap();
        assert_eq!(mac.open(&input).unwrap(), (RecordType::Input, b"in".to_vec()));
    }

    #[test]
    fn a_replayed_skipped_or_forged_record_closes_the_channel_for_good() {
        let (mut mac, mut device) = pair();
        let r0 = mac.seal(RecordType::Video, b"a").unwrap();
        let r1 = mac.seal(RecordType::Video, b"b").unwrap();
        assert_eq!(device.open(&r1), Err(ChannelError::OutOfOrder));
        assert!(device.is_closed());
        assert_eq!(device.open(&r0), Err(ChannelError::Closed));

        let (mut mac, mut device) = pair();
        let mut forged = mac.seal(RecordType::Video, b"a").unwrap();
        *forged.last_mut().unwrap() ^= 1;
        assert_eq!(device.open(&forged), Err(ChannelError::AuthenticationFailed));
        assert_eq!(device.open(&mac.seal(RecordType::Video, b"b").unwrap()), Err(ChannelError::Closed));
    }

    #[test]
    fn the_record_type_is_authenticated() {
        let (mut mac, mut device) = pair();
        let mut record = mac.seal(RecordType::Video, b"a").unwrap();
        record[0] = RecordType::Control as u8;
        assert_eq!(device.open(&record), Err(ChannelError::AuthenticationFailed));
    }
}
