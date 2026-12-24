//! This PC's own QR-registered phones as the watcher of a Cloudflare connection (rule ② of
//! docs/handoff/2026-11-08-2ho-windows-build/SCREEN-COMMUNITY.md, the Mac's `ScreenPeerKeys.phoneWatchOpen`):
//! a registration still in use (90 days) and a push round within the last 90 seconds that reported at least one of
//! those phones watching (`watching ≥ 1`, its 「알림 받기」). With it the connection notice, the phone's remote
//! 「이 기기 해지」 and liveness hold exactly as with the community's admin phone. Nothing else stands in for a watcher.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use crate::access::Signer;
use crate::host::HostAdmission;
use crate::phone::{is_display_safe_name, MAX_TEXT_BYTES};
use crate::phones::{in_use, Phone, Registry};
use crate::push::{self, Client, Command, EventKind, Liveness, Outcome, Poller, PushError, Round};
use crate::sha256;
use crate::value::unb64;

pub struct PhoneWatch {
    pub registry: Arc<Registry>,
    pub liveness: Liveness,
    poller: Poller,
    signer: Arc<dyn Signer + Send + Sync>,
    /// This PC's name as the phones show it.
    pub pc_name: String,
    told: Mutex<HashMap<String, u64>>,
}

/// `ScreenCommunityConnectionNotification.displayName`: at most 64 UTF-8 bytes and 32 characters, cut with 「…」.
pub fn display_name(source: &str, fallback: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    let normalized: String = source.nfc().collect();
    let mut result = String::new();
    for c in normalized.chars() {
        let candidate = format!("{result}{c}");
        if candidate.len() > MAX_TEXT_BYTES || candidate.chars().count() > 32 {
            break;
        }
        result = candidate;
    }
    if result != normalized {
        while !result.is_empty() && (format!("{result}…").len() > MAX_TEXT_BYTES || format!("{result}…").chars().count() > 32) {
            result.pop();
        }
        if !result.is_empty() {
            result.push('…');
        }
    }
    if is_display_safe_name(&result, MAX_TEXT_BYTES) {
        result
    } else {
        fallback.into()
    }
}

/// The key a connection notice names as the actor, and the IDs a phone's 「해제」 may name for that connection
/// (`ScreenService.communitySessionIDs`): a phone's use-episode key, a desktop's own key.
pub fn actor_id(admission: &HostAdmission) -> Option<[u8; 32]> {
    let text = if admission.is_mobile() { &admission.use_session.as_ref()?.public_key } else { &admission.controller.public_key };
    let raw = unb64(text, 87).ok().filter(|r| r.len() == 65 && r[0] == 4)?;
    Some(sha256(&raw))
}

impl PhoneWatch {
    pub fn new(registry: Arc<Registry>, client: Client, signer: Arc<dyn Signer + Send + Sync>, pc_name: &str) -> Self {
        let fingerprint = sha256(&signer.public_key());
        PhoneWatch {
            registry,
            liveness: Liveness::default(),
            poller: Poller::new(client, fingerprint),
            signer,
            pc_name: display_name(pc_name, "Windows PC"),
            told: Mutex::new(HashMap::new()),
        }
    }

    /// `ScreenPeerKeys.phoneWatchOpen`.
    pub fn open(&self, now_ms: u64) -> bool {
        self.registry.phone_in_use(now_ms) && self.liveness.is_watching(now_ms)
    }

    /// One push round (`ScreenPush.started`'s loop body). An answered round updates the liveness; a failed one leaves
    /// it to run out by itself.
    pub fn round(&self, apply: &mut dyn FnMut(&Command) -> Outcome, now_ms: u64) -> Result<Round, PushError> {
        let ids = in_use(&self.registry.list(), now_ms);
        if ids.is_empty() {
            // No phone in use: nothing to ask the relay, and both windows close.
            self.liveness.note_round(0, 0, now_ms);
            return Ok(Round { added: 0, watching: None });
        }
        let registry = self.registry.clone();
        let key = move |id: &[u8; 32]| registry.key(id, now_ms);
        let round = self.poller.poll(&*self.signer, &ids, &key, apply, now_ms)?;
        self.liveness.note_round(ids.len(), round.watching.unwrap_or(0), now_ms);
        if round.added > 0 {
            // At once, so the phone hears within seconds.
            let _ = self.poller.deliver(&*self.signer, &ids, now_ms);
        }
        Ok(round)
    }

    /// The results still waiting, once more (after a remote 「화면 제어 전체 끄기」).
    pub fn deliver(&self, now_ms: u64) {
        let ids = in_use(&self.registry.list(), now_ms);
        let _ = self.poller.deliver(&*self.signer, &ids, now_ms);
    }

    fn coalesced(&self, key: String, now_ms: u64) -> bool {
        let mut told = self.told.lock().unwrap_or_else(|e| e.into_inner());
        told.retain(|_, at| now_ms.saturating_sub(*at) < push::COALESCING_MS);
        if told.contains_key(&key) {
            return true;
        }
        told.insert(key, now_ms);
        false
    }

    /// The signed event for an admitted Cloudflare connection, or none when no phone is left to tell.
    pub fn connection_event(&self, admission: &HostAdmission, now_ms: u64) -> Option<Vec<u8>> {
        let actor = actor_id(admission)?;
        let c = &admission.controller;
        let key = format!("unified:{}:{}:{}:{}:{}:{}", c.profile_id, c.community_id, c.enrollment_id, c.revision, c.key_epoch, crate::value::b64(&actor));
        let recipients = push::recipients(&in_use(&self.registry.list(), now_ms), &actor);
        if recipients.is_empty() || self.coalesced(key, now_ms) {
            return None;
        }
        let (kind, fallback) = if admission.is_mobile() { (EventKind::Connected, "커뮤니티 모바일") } else { (EventKind::ControllerConnected, "커뮤니티 Mac") };
        push::event(&self.signer.public_key(), kind, now_ms, &self.pc_name, &actor, &display_name(&c.name, fallback), &recipients, now_ms, None).ok()
    }

    /// Kind 2 for a phone just registered here, told to the others.
    pub fn registered_event(&self, phone: &Phone, now_ms: u64) -> Option<Vec<u8>> {
        let actor = phone.id();
        let recipients = push::recipients(&in_use(&self.registry.list(), now_ms), &actor);
        if recipients.is_empty() || self.coalesced(format!("2:{}", phone.id_hex()), now_ms) {
            return None;
        }
        push::event(&self.signer.public_key(), EventKind::Registered, now_ms, &self.pc_name, &actor, &display_name(&phone.name, "등록된 기기"), &recipients, now_ms, None).ok()
    }

    /// Sends one event once, on its own thread: nothing waits on it.
    pub fn send(self: &Arc<Self>, message: Vec<u8>) {
        let watch = self.clone();
        let _ = std::thread::Builder::new().name("agentstoz-screen-notify".into()).spawn(move || {
            let _ = push::notify(&watch.poller.client, &*watch.signer, message);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_names_are_cut_like_the_mac() {
        assert_eq!(display_name("최천성의 iPhone", "x"), "최천성의 iPhone");
        let long = "가".repeat(40);
        let cut = display_name(&long, "x");
        assert!(cut.ends_with('…') && cut.len() <= 64 && cut.chars().count() <= 32, "{cut}");
        assert_eq!(display_name("\u{202E}", "커뮤니티 Mac"), "커뮤니티 Mac");
    }
}
