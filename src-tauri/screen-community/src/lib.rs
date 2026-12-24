//! AgentsToZ Screen community protocol 6, byte-compatible with
//! `native/screen-control/Sources/ScreenControlCore` (CommunityScreenHandshake.swift, Handshake.swift,
//! SecureChannel.swift, Encoding.swift). Nothing here is platform specific: the Windows key broker,
//! relay socket and Viewer window are built on top of it.

pub mod access;
pub mod appattest;
pub mod channel;
pub mod component_proof;
pub mod consent;
pub mod phone;
pub mod phone_watch;
pub mod phones;
pub mod push;
pub mod qr;
pub mod client;
pub mod handshake;
pub mod host;
pub mod length_prefixed;
pub mod media;
pub mod net;
pub mod relay;
pub mod screen;
pub mod enrollment;
pub mod journal_file;
#[cfg(windows)]
pub mod tpm;
pub mod value;
pub mod viewer;
pub mod receiver;
pub mod safety;
pub mod session;
#[cfg(windows)]
pub mod win;

pub const PROTOCOL_NAME: &str = "agentstoz.screen-control";
pub const COMMUNITY_VERSION: u16 = 6;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WireError {
    Malformed,
}

pub fn sha256(data: &[u8]) -> [u8; 32] {
    use sha2::Digest;
    sha2::Sha256::digest(data).into()
}

/// `"agentstoz.screen-control/v<version>"` — `ScreenControlProtocol.label(version:)`.
pub fn label(version: u16) -> String {
    format!("{PROTOCOL_NAME}/v{version}")
}
