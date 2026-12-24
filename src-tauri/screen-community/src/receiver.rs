//! The receiving desktop as a service (`ScreenCommunityBroker` + `ScreenCommunitySafetyPoller` + the community part
//! of `ScreenService` on the Mac). Platform independent; the Windows capture and input come in through [`Platform`].
//!
//! Order of trust, which nothing here skips:
//! 1. Sharing starts only from [`Service::start`], which the app calls after the person turned 「원격 허용」 on and
//!    passed Windows Hello. Nothing is resumed by itself after a restart.
//! 2. Every 30 s the receiver polls its safety round. Only a verified round that lists at least one watcher opens the
//!    relay; `SAFETY_NO_WATCHER`, any failure, or a stale witness closes it and ends the session.
//! 3. A peer is answered only when it is a current member of this community's directory (and, for a phone, its use
//!    session is current at the issuer), not denied here, and admitted by protocol 6.
//! 4. A desktop controller gets input only under `screen.desktop-trust` on both ends; otherwise it watches.

use std::collections::{BTreeMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::access::{authorization_digest, AccessError, AccessRequest, Authority, Authorization, DeviceKind, Envelope, Reply, Signer, UseSession};
use crate::host::{Binding, HostAdmission, HostHandshake, NonceCache};
use crate::media::SessionEndReason;
use crate::net::{now_ms, RelayConnection, RelayStream, TicketProvider};
use crate::safety::{self, Action, Command, HostSession, HostState, Outcome, Power, Round};
use crate::session::{FrameLink, HoldMode, Injector, InputHold, InputReceiver, PhysicalInput, Plan, Screen, Session};
use crate::phone_watch::{actor_id, PhoneWatch};
use crate::push;
use crate::value::{b64, is_id, new_id};

/// Which community enrollment this PC receives as (written by the registration flow).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Enrollment {
    pub community_id: String,
    pub enrollment_id: String,
}

/// Sends one signed access request and returns the issuer-verified reply.
pub trait Access: Send + Sync {
    fn send(&self, request: &AccessRequest) -> Result<Reply, AccessError>;
}

/// The issuer over HTTPS, every request signed by the host key.
pub struct Http {
    pub authority: Authority,
    pub signer: Arc<dyn Signer + Send + Sync>,
}

impl Access for Http {
    fn send(&self, request: &AccessRequest) -> Result<Reply, AccessError> {
        crate::net::exchange(&self.authority, request, &*self.signer)
    }
}

/// Makes a `Send` signer (a TPM key) shareable across the service's threads.
pub struct Locked<S>(pub Mutex<S>);

impl<S: Signer + Send> Signer for Locked<S> {
    fn public_key(&self) -> [u8; 65] {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).public_key()
    }
    fn sign(&self, message: &[u8]) -> Result<[u8; 64], AccessError> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).sign(message)
    }
}

// MARK: - Persisted state

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Activation {
    pub id: String,
    pub since: u64,
    pub enabled: bool,
}

/// What survives restarts (`ScreenCommunityBroker.State`). The observation sequence only ever rises.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Persisted {
    pub observation_sequence: u64,
    pub activation: Option<Activation>,
    pub denied: Vec<String>,
    /// Host-signed results not yet acknowledged by the issuer, with the time they may be dropped.
    pub results: Vec<(Envelope, u64)>,
    /// Commands already started: a command id is executed at most once, even across a crash.
    pub pending: BTreeMap<String, u64>,
    /// 「직접 하기」 stays on for the next session until the owner hands input back.
    pub input_held: bool,
}

impl Persisted {
    pub fn to_value(&self) -> Value {
        json!({
            "version": 1,
            "observationSequence": self.observation_sequence,
            "activation": self.activation.as_ref().map(|a| json!({"id": a.id, "since": a.since, "enabled": a.enabled})),
            "denied": self.denied,
            "results": self.results.iter().map(|(e, at)| json!({"envelope": e.to_value(), "retireAt": at})).collect::<Vec<_>>(),
            "pending": self.pending,
            "inputHeld": self.input_held,
        })
    }

    pub fn from_value(v: &Value) -> Option<Self> {
        if v["version"] != 1 {
            return None;
        }
        let activation = match &v["activation"] {
            Value::Null => None,
            a => Some(Activation { id: a["id"].as_str()?.to_owned(), since: a["since"].as_u64()?, enabled: a["enabled"].as_bool()? }),
        };
        let results = v["results"]
            .as_array()?
            .iter()
            .map(|r| Some((Envelope::from_value(&r["envelope"]).ok()?, r["retireAt"].as_u64()?)))
            .collect::<Option<Vec<_>>>()?;
        let pending = v["pending"].as_object()?.iter().map(|(k, at)| Some((k.clone(), at.as_u64()?))).collect::<Option<BTreeMap<_, _>>>()?;
        Some(Persisted {
            observation_sequence: v["observationSequence"].as_u64()?,
            activation,
            denied: v["denied"].as_array()?.iter().map(|d| d.as_str().map(str::to_owned)).collect::<Option<Vec<_>>>()?,
            results,
            pending,
            input_held: v["inputHeld"].as_bool()?,
        })
    }
}

/// A JSON file written whole and renamed into place. `None` keeps the state in memory only (tests).
pub struct Store {
    path: Option<PathBuf>,
    state: Mutex<Persisted>,
}

impl Store {
    pub fn open(path: Option<PathBuf>) -> Result<Self, AccessError> {
        let state = match &path {
            Some(p) if p.exists() => {
                let text = std::fs::read(p).map_err(|_| AccessError::Service("STATE_UNREADABLE".into()))?;
                let value: Value = serde_json::from_slice(&text).map_err(|_| AccessError::Service("STATE_UNREADABLE".into()))?;
                // An unreadable file is never silently reset: the observation sequence must not go backwards.
                Persisted::from_value(&value).ok_or(AccessError::Service("STATE_UNREADABLE".into()))?
            }
            _ => Persisted::default(),
        };
        Ok(Store { path, state: Mutex::new(state) })
    }

    pub fn read(&self) -> Persisted {
        self.state.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// Changes the state and saves it before returning. A failed save leaves the old state in place.
    pub fn update<T>(&self, change: impl FnOnce(&mut Persisted) -> T) -> Result<T, AccessError> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = state.clone();
        let out = change(&mut next);
        if let Some(path) = &self.path {
            let bytes = serde_json::to_vec_pretty(&next.to_value()).expect("JSON serializes");
            let temp = path.with_extension("tmp");
            if let Some(dir) = path.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            std::fs::write(&temp, &bytes).and_then(|_| std::fs::rename(&temp, path)).map_err(|_| AccessError::Service("STATE_NOT_SAVED".into()))?;
        }
        *state = next;
        Ok(out)
    }
}

// MARK: - The receiver's issuer conversations

/// The receiving enrollment's issuer state and safety bookkeeping (`ScreenCommunityBroker`).
pub struct Receiver {
    pub authority: Authority,
    pub enrollment: Enrollment,
    pub signer: Arc<dyn Signer + Send + Sync>,
    access: Arc<dyn Access>,
    pub store: Store,
    own: Mutex<Option<Authorization>>,
    directory: Mutex<Vec<Authorization>>,
}

fn code(e: &AccessError) -> String {
    match e {
        AccessError::Service(c) | AccessError::Signer(c) => c.clone(),
        other => format!("{other:?}").to_uppercase(),
    }
}

impl Receiver {
    pub fn new(authority: Authority, enrollment: Enrollment, signer: Arc<dyn Signer + Send + Sync>, access: Arc<dyn Access>, store: Store) -> Self {
        Receiver { authority, enrollment, signer, access, store, own: Mutex::new(None), directory: Mutex::new(Vec::new()) }
    }

    /// `receiver-status`: this PC's current authorization. It must be a desktop that may receive, bound to the host key.
    pub fn refresh(&self, now: u64) -> Result<Authorization, AccessError> {
        let e = &self.enrollment;
        let request = AccessRequest::new("receiver-status", Some(&e.enrollment_id), vec![json!(e.community_id)], now)?;
        let own = self.access.send(&request)?.authorization(&self.authority, now)?;
        if own.community_id != e.community_id
            || own.enrollment_id != e.enrollment_id
            || own.device_kind != DeviceKind::Desktop
            || !own.has("screen.receive.view")
            || own.host_public_key != b64(&self.signer.public_key())
        {
            return Err(AccessError::WrongCommunity);
        }
        let directory = self.access.send(&crate::access::receiver::directory(&own, now)?)?.directory(&self.authority, &own.community_id, now)?;
        *self.directory.lock().unwrap_or_else(|e| e.into_inner()) = directory;
        *self.own.lock().unwrap_or_else(|e| e.into_inner()) = Some(own.clone());
        Ok(own)
    }

    pub fn own(&self) -> Option<Authorization> {
        self.own.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn member(&self, enrollment_id: &str, now: u64) -> Option<Authorization> {
        self.directory.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|a| a.enrollment_id == enrollment_id && a.is_current(now)).cloned()
    }

    /// A new activation each time sharing is turned on; its pending commands start empty.
    pub fn begin_activation(&self, now: u64) -> Result<Activation, AccessError> {
        let next = Activation { id: new_id(), since: now, enabled: true };
        self.store.update(|s| {
            s.activation = Some(next.clone());
            s.pending.clear();
        })?;
        Ok(next)
    }

    pub fn end_activation(&self) -> Result<(), AccessError> {
        self.store.update(|s| {
            if let Some(a) = &mut s.activation {
                a.enabled = false;
            }
        })
    }

    fn observe(&self, power: Power, session: Option<HostSession>) -> Result<HostState, AccessError> {
        // Persisted before the poll is dispatched, never reset.
        let sequence = self.store.update(|s| {
            s.observation_sequence += 1;
            s.observation_sequence
        })?;
        Ok(HostState { power, held: false, session, observation_sequence: sequence })
    }

    fn carried(&self, now: u64) -> Result<Vec<Envelope>, AccessError> {
        self.store.update(|s| {
            s.results.retain(|(_, retire)| *retire > now);
            s.results.iter().take(16).map(|(e, _)| e.clone()).collect()
        })
    }

    fn acknowledge(&self, carried: &[Envelope]) -> Result<(), AccessError> {
        if carried.is_empty() {
            return Ok(());
        }
        self.store.update(|s| s.results.retain(|(e, _)| !carried.iter().any(|c| c.payload == e.payload)))
    }

    /// One safety round (`ScreenCommunityBroker.safetyPoll`). Refreshes this PC's authorization and the directory
    /// first; every watcher must still be a current member with the same policy.
    pub fn poll(&self, activation: &Activation, session: Option<HostSession>, now: u64) -> Result<Round, AccessError> {
        if self.store.read().activation.as_ref() != Some(activation) || !activation.enabled {
            return Err(AccessError::Service("SAFETY_INACTIVE".into()));
        }
        let own = self.refresh(now)?;
        let carried = self.carried(now)?;
        let state = self.observe(Power::On, session)?;
        let request = safety::poll_request(&own, &activation.id, 0, carried.iter().map(Envelope::to_value).collect(), &state, now)?;
        let reply = self.access.send(&request)?;
        let round = Round::verify(&reply.envelope, &self.authority, &own, &activation.id, &request, now, false)?;
        if self.store.read().observation_sequence != state.observation_sequence {
            return Err(AccessError::Service("SAFETY_INACTIVE".into())); // a newer observation went out meanwhile
        }
        for w in &round.watchers {
            match self.member(&w.enrollment_id, now) {
                Some(peer) if authorization_digest(&peer) == w.policy_digest => {}
                _ => return Err(AccessError::Service("SAFETY_WATCHER_CHANGED".into())),
            }
        }
        self.acknowledge(&carried)?;
        Ok(round)
    }

    /// Runs a watcher's stop at most once and stores its host-signed result (`performSafetyCommand`).
    pub fn perform(&self, command: &Command, activation: &Activation, now: u64, apply: impl FnOnce() -> Outcome) -> Result<Outcome, AccessError> {
        let own = self.own().ok_or(AccessError::Expired)?;
        let current = self.store.read();
        let watcher_ok = self.member(&command.authorization.enrollment_id, now).is_some_and(|w| authorization_digest(&w) == authorization_digest(&command.authorization));
        if current.activation.as_ref().map(|a| (&a.id, a.enabled)) != Some((&activation.id, true))
            || authorization_digest(&own) != command.receiver_policy_digest
            || !watcher_ok
        {
            return Err(AccessError::Service("SAFETY_INACTIVE".into()));
        }
        if current.pending.contains_key(&command.command_id) {
            // Started before: a stored result means it finished; otherwise its outcome is unknown and never replayed.
            if current.results.iter().any(|(e, _)| safety::result_command_id(e).as_deref() == Some(command.command_id.as_str())) {
                return Ok(Outcome::NothingToDo);
            }
            return Err(AccessError::Service("SAFETY_COMMAND_UNKNOWN".into()));
        }
        if current.pending.len() >= 256 || current.results.len() >= 256 {
            return Err(AccessError::Service("SAFETY_RECEIPT_LIMIT".into()));
        }
        self.store.update(|s| {
            s.pending.retain(|_, expires| *expires > now);
            s.pending.insert(command.command_id.clone(), command.expires_at);
        })?;
        let outcome = apply();
        let result = safety::host_result(&own, &activation.id, &command.command_id, outcome, &*self.signer, now)?;
        self.store.update(|s| {
            if outcome == Outcome::TurnedOff {
                if let Some(a) = &mut s.activation {
                    a.enabled = false;
                }
            }
            s.results.push((result, command.accepted_at + 604_800_000));
        })?;
        Ok(outcome)
    }

    /// After turning off: delivers stored results with an acknowledgement-only poll.
    pub fn flush(&self, activation: &Activation, now: u64) -> Result<(), AccessError> {
        let carried = self.carried(now)?;
        if carried.is_empty() {
            return Ok(());
        }
        let own = self.own().filter(|o| o.is_current(now)).ok_or(AccessError::Expired)?;
        let state = self.observe(Power::Off, None)?;
        let request = safety::poll_request(&own, &activation.id, 0, carried.iter().map(Envelope::to_value).collect(), &state, now)?;
        let reply = self.access.send(&request)?;
        Round::verify(&reply.envelope, &self.authority, &own, &activation.id, &request, now, true)?;
        self.acknowledge(&carried)
    }

    pub fn deny(&self, enrollment_id: &str) -> Result<(), AccessError> {
        if !is_id(enrollment_id) {
            return Err(AccessError::Malformed);
        }
        self.store.update(|s| {
            if !s.denied.iter().any(|d| d == enrollment_id) && s.denied.len() < 1024 {
                s.denied.push(enrollment_id.to_owned());
            }
        })
    }

    /// `ScreenCommunityBroker.admitted`: a current directory member with the same policy, not denied here; a phone's
    /// use session must also be the issuer's current one.
    pub fn admits(&self, controller: &Authorization, session: Option<&UseSession>, now: u64) -> Result<(), AccessError> {
        if self.store.read().denied.iter().any(|d| *d == controller.enrollment_id) {
            return Err(AccessError::Service("SAFETY_PEER_DENIED".into()));
        }
        let member = self.member(&controller.enrollment_id, now).ok_or(AccessError::Service("NOT_A_MEMBER".into()))?;
        if authorization_digest(&member) != authorization_digest(controller) {
            return Err(AccessError::Service("NOT_A_MEMBER".into()));
        }
        if let Some(presented) = session {
            let own = self.own().ok_or(AccessError::Expired)?;
            let request = crate::access::receiver::session(&own, &controller.enrollment_id, &presented.session_id, now)?;
            let current = self.access.send(&request)?.session(controller, now)?;
            if current.session_id != presented.session_id || current.public_key != presented.public_key || !current.has("screen.view") {
                return Err(AccessError::Service("SESSION_CHANGED".into()));
            }
        }
        Ok(())
    }

    /// A host relay ticket for a connection, bound to the host key (`receiver-ticket`).
    pub fn ticket(&self, connection_id: &str, now: u64) -> Result<crate::access::RelayTicket, AccessError> {
        let own = self.own().filter(|o| o.is_current(now)).ok_or(AccessError::Expired)?;
        self.access.send(&crate::access::receiver::ticket(&own, connection_id, now)?)?.screen_host_ticket(&own, connection_id, now)
    }
}

// MARK: - The running service

/// This computer's screen and input for one session.
pub trait Platform: Send + Sync {
    fn screen(&self, display: u8) -> Result<Box<dyn Screen>, ()>;
    fn injector(&self, display: u8) -> Box<dyn Injector>;
    fn physical(&self) -> Arc<dyn PhysicalInput>;
    /// Polled often: the lock screen, sleep or a user switch end the session.
    fn interrupted(&self) -> Option<SessionEndReason>;
}

/// Opens the host relay connection (the real relay, or a fixture in tests).
pub type RelayOpener = Box<dyn Fn(&Authorization, TicketProvider) -> Result<RelayConnection, AccessError> + Send + Sync>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Phase {
    Off,
    /// Checking registration and the first safety round.
    Preparing,
    /// Genuine and current, but nobody watches: closed (`SAFETY_NO_WATCHER`).
    NoWatcher,
    /// Watched and reachable; waiting for a viewer.
    Ready,
    /// A safety check failed; closed until the next good round.
    Unavailable(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActiveSession {
    pub channel_id: String,
    pub controller_enrollment_id: String,
    pub controller_name: String,
    pub can_control: bool,
    pub mobile: bool,
    pub since: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Status {
    pub phase: Phase,
    pub session: Option<ActiveSession>,
    pub input_held: bool,
    pub watchers: usize,
    /// This PC's own QR-registered phone watches it now (rule ②), whatever the community round said.
    pub phone_watching: bool,
    /// Why sharing went off by itself (a phone's remote 「화면 제어 전체 끄기」).
    pub notice: Option<String>,
}

struct Running {
    session: ActiveSession,
    end: Box<dyn Fn(SessionEndReason) + Send + Sync>,
    hold: Arc<InputHold>,
    authorized: Arc<AtomicBool>,
    use_session: Option<UseSession>,
    /// The IDs a phone's remote 「해제」 may name for this connection (`communitySessionIDs`).
    actor_ids: Vec<[u8; 32]>,
}

struct Inner {
    receiver: Arc<Receiver>,
    platform: Arc<dyn Platform>,
    opener: RelayOpener,
    stop: AtomicBool,
    status: Mutex<Status>,
    running: Mutex<Option<Running>>,
    replay: NonceCache,
    witness_until: Mutex<Option<Instant>>,
    /// Rule ②: this PC's own QR phones (None without a push relay in the build, or no phones).
    phones: Option<Arc<PhoneWatch>>,
    /// Community devices a phone of this PC 「해제」d from afar: refused until sharing is turned off here
    /// (`remotelyRefusedEnrollments`). The community registration itself is the issuer's.
    refused: Mutex<HashSet<String>>,
    on_since: u64,
    remote_off: AtomicBool,
}

impl Inner {
    fn set_phase(&self, phase: Phase, watchers: usize) {
        let mut s = self.status.lock().unwrap_or_else(|e| e.into_inner());
        s.phase = phase;
        s.watchers = watchers;
    }

    fn community_watched(&self) -> bool {
        self.witness_until.lock().unwrap_or_else(|e| e.into_inner()).is_some_and(|until| Instant::now() < until)
    }

    /// Rule ②, with this PC's own receiving authorization still current (the Mac's admission checks it beside).
    fn phone_watched(&self) -> bool {
        let now = now_ms();
        self.phones.as_ref().is_some_and(|p| p.open(now)) && self.receiver.own().is_some_and(|o| o.is_current(now))
    }

    /// `ScreenService.unifiedWatched`: the community's admin-phone watcher, or this PC's own QR phone. Nothing else.
    fn watched(&self) -> bool {
        self.community_watched() || self.phone_watched()
    }

    fn end_session(&self, reason: SessionEndReason) {
        if let Some(r) = self.running.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            r.authorized.store(false, Ordering::SeqCst);
            (r.end)(reason);
        }
    }

    fn is_refused(&self, enrollment_id: &str) -> bool {
        self.refused.lock().unwrap_or_else(|e| e.into_inner()).contains(enrollment_id)
    }

    /// What a phone's remote command may still reach here (`ScreenPush.remoteStopState`).
    fn phone_state(&self, phones: &PhoneWatch, now: u64) -> push::State {
        let mut state = push::State { on_since: Some(self.on_since), ..Default::default() };
        for p in phones.registry.list().iter().filter(|p| !p.is_expired(now)) {
            state.registered_at.insert(p.id(), p.registered_at);
        }
        if let Some(r) = self.running.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            if let Some(first) = r.actor_ids.first() {
                state.session = Some((*first, r.session.since));
            }
            for id in &r.actor_ids {
                let at = state.registered_at.get(id).copied().unwrap_or(0).max(r.session.since);
                state.registered_at.insert(*id, at);
            }
        }
        state
    }

    /// `ScreenPush.apply`: every effect only takes access away.
    fn phone_command(&self, phones: &PhoneWatch, command: &push::Command, now: u64) -> push::Outcome {
        let (effect, outcome) = push::decide(command, &self.phone_state(phones, now));
        match effect {
            Some(push::Effect::EndSession) => self.end_session(SessionEndReason::EndedAtMac),
            Some(push::Effect::Revoke(id)) => {
                if phones.registry.list().iter().any(|p| p.id() == id) {
                    if phones.registry.remove(&id).is_err() {
                        // An in-memory removal is not a durable revocation: stop receiving instead.
                        self.turn_off_remotely("등록 해지를 저장하지 못해 원격 허용을 껐습니다. 이 PC에서 다시 해지하세요.".into());
                    }
                } else if let Some(enrollment) = self.connected_enrollment(&id) {
                    self.refused.lock().unwrap_or_else(|e| e.into_inner()).insert(enrollment);
                    self.end_session(SessionEndReason::Revoked);
                } else {
                    return push::Outcome::NothingToDo;
                }
            }
            Some(push::Effect::TurnOff) => {
                let sender = phones.registry.list().into_iter().find(|p| p.id() == command.device_id()).map(|p| p.name).unwrap_or_else(|| "등록된 기기".into());
                self.turn_off_remotely(format!("‘{sender}’에서 원격 허용을 껐습니다. 다시 켜려면 이 PC에서 켜 주세요."));
            }
            None => {}
        }
        outcome
    }

    /// The enrollment of the running connection when `id` names it (the lock is released before anything ends it).
    fn connected_enrollment(&self, id: &[u8; 32]) -> Option<String> {
        let running = self.running.lock().unwrap_or_else(|e| e.into_inner());
        running.as_ref().filter(|r| r.actor_ids.contains(id)).map(|r| r.session.controller_enrollment_id.clone())
    }

    fn turn_off_remotely(&self, notice: String) {
        self.status.lock().unwrap_or_else(|e| e.into_inner()).notice = Some(notice);
        self.remote_off.store(true, Ordering::SeqCst);
        self.end_session(SessionEndReason::TurnedOffFromDevice);
    }

    fn host_session(&self) -> Option<HostSession> {
        self.running.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|r| HostSession {
            channel_id: r.session.channel_id.clone(),
            controller_enrollment_id: r.session.controller_enrollment_id.clone(),
            since: r.session.since,
        })
    }
}

/// The receiving service while sharing is on. Dropping or [`Service::stop`] turns sharing off.
pub struct Service {
    inner: Arc<Inner>,
    control: Option<thread::JoinHandle<()>>,
    push: Option<thread::JoinHandle<()>>,
}

impl Service {
    /// Starts sharing. Call only from the person's own 「원격 허용 켜기」 after Windows Hello.
    pub fn start(receiver: Arc<Receiver>, platform: Arc<dyn Platform>, opener: RelayOpener) -> Self {
        Self::start_with_phones(receiver, platform, opener, None)
    }

    /// `start`, with this PC's QR phones as the second watcher (rule ②) when the build has a push relay.
    pub fn start_with_phones(receiver: Arc<Receiver>, platform: Arc<dyn Platform>, opener: RelayOpener, phones: Option<Arc<PhoneWatch>>) -> Self {
        let input_held = receiver.store.read().input_held;
        let inner = Arc::new(Inner {
            receiver,
            platform,
            opener,
            stop: AtomicBool::new(false),
            status: Mutex::new(Status { phase: Phase::Preparing, session: None, input_held, watchers: 0, phone_watching: false, notice: None }),
            running: Mutex::new(None),
            replay: NonceCache::default(),
            witness_until: Mutex::new(None),
            phones,
            refused: Mutex::new(HashSet::new()),
            on_since: now_ms(),
            remote_off: AtomicBool::new(false),
        });
        let control_inner = inner.clone();
        let control = thread::Builder::new().name("agentstoz-screen-receiver".into()).spawn(move || control_loop(control_inner)).ok();
        let push = inner.phones.is_some().then(|| {
            let push_inner = inner.clone();
            thread::Builder::new().name("agentstoz-screen-push".into()).spawn(move || phone_loop(push_inner)).ok()
        });
        Service { inner, control, push: push.flatten() }
    }

    pub fn status(&self) -> Status {
        let mut status = self.inner.status.lock().unwrap_or_else(|e| e.into_inner()).clone();
        status.phone_watching = status.phase != Phase::Off && self.inner.phone_watched();
        status
    }

    /// The QR phones this service watches with, for the registration window (kind 2 notices).
    pub fn phones(&self) -> Option<Arc<PhoneWatch>> {
        self.inner.phones.clone()
    }

    /// 「직접 하기」: remote input pauses now and in later sessions until handed back.
    pub fn pause_input(&self) -> Result<(), AccessError> {
        self.inner.receiver.store.update(|s| s.input_held = true)?;
        if let Some(r) = self.inner.running.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            r.hold.pause();
        }
        self.inner.status.lock().unwrap_or_else(|e| e.into_inner()).input_held = true;
        Ok(())
    }

    /// 「다시 넘기기」: the caller has already confirmed the owner with Windows Hello.
    pub fn resume_input(&self) -> Result<(), AccessError> {
        self.inner.receiver.store.update(|s| s.input_held = false)?;
        if let Some(r) = self.inner.running.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            r.hold.resume();
        }
        self.inner.status.lock().unwrap_or_else(|e| e.into_inner()).input_held = false;
        Ok(())
    }

    /// 「세션 끝내기」 at this PC.
    pub fn end_session(&self) {
        self.inner.end_session(SessionEndReason::EndedAtMac);
    }

    /// Turns sharing off: ends the session, closes the relay, ends the activation.
    pub fn stop(mut self) {
        self.shutdown();
    }

    fn shutdown(&mut self) {
        self.inner.stop.store(true, Ordering::SeqCst);
        self.inner.end_session(SessionEndReason::TurnedOff);
        if let Some(c) = self.control.take() {
            let _ = c.join();
        }
        if let Some(p) = self.push.take() {
            let _ = p.join();
        }
    }
}

impl Drop for Service {
    fn drop(&mut self) {
        self.shutdown();
    }
}

const RECHECK: Duration = Duration::from_secs(20);

fn control_loop(inner: Arc<Inner>) {
    let receiver = inner.receiver.clone();
    let activation = match receiver.refresh(now_ms()).and_then(|_| receiver.begin_activation(now_ms())) {
        Ok(a) => a,
        Err(e) => {
            inner.set_phase(Phase::Unavailable(code(&e)), 0);
            while !inner.stop.load(Ordering::SeqCst) {
                thread::sleep(Duration::from_millis(100));
            }
            inner.set_phase(Phase::Off, 0);
            return;
        }
    };
    let mut relay: Option<RelayConnection> = None;
    let mut next_poll = Instant::now();
    let mut next_recheck = Instant::now() + RECHECK;
    let mut turned_off_remotely = false;
    while !inner.stop.load(Ordering::SeqCst) {
        let now = Instant::now();
        if now >= next_poll {
            next_poll = now + Duration::from_secs(safety::POLL_INTERVAL_SECS);
            let dispatch = Instant::now();
            match receiver.poll(&activation, inner.host_session(), now_ms()) {
                Ok(round) => {
                    let span = round.expires_at.saturating_sub(round.issued_at).min(safety::WITNESS_MAX_SECS * 1000);
                    *inner.witness_until.lock().unwrap_or_else(|e| e.into_inner()) = Some(dispatch + Duration::from_millis(span));
                    inner.set_phase(Phase::Ready, round.watchers.len());
                    for command in &round.commands {
                        let outcome = receiver.perform(command, &activation, now_ms(), || apply(&inner, command));
                        if outcome == Ok(Outcome::TurnedOff) {
                            turned_off_remotely = true;
                        }
                    }
                }
                Err(e) => {
                    *inner.witness_until.lock().unwrap_or_else(|e| e.into_inner()) = None;
                    let phase = if e == AccessError::Service("SAFETY_NO_WATCHER".into()) { Phase::NoWatcher } else { Phase::Unavailable(code(&e)) };
                    inner.set_phase(phase, 0);
                }
            }
        }
        if turned_off_remotely || inner.remote_off.load(Ordering::SeqCst) {
            break;
        }
        if !inner.watched() {
            // No witness: nothing is reachable and nothing continues.
            if let Some(r) = relay.take() {
                r.close();
            }
            inner.end_session(SessionEndReason::EndedAtMac);
        } else if relay.as_ref().is_none_or(|r| r.is_closed()) {
            relay = open_relay(&inner);
        }
        if let Some(reason) = inner.platform.interrupted() {
            inner.end_session(reason);
        }
        if Instant::now() >= next_recheck {
            next_recheck = Instant::now() + RECHECK;
            recheck(&inner);
        }
        match relay.as_ref().and_then(|r| r.accept(Duration::from_millis(200)).map(|s| (s, r.connection_id.clone()))) {
            Some((stream, host_connection)) => {
                let busy = inner.running.lock().unwrap_or_else(|e| e.into_inner()).is_some();
                if busy {
                    stream.cancel(); // one session at a time
                } else {
                    let worker = inner.clone();
                    let _ = thread::Builder::new().name("agentstoz-screen-session".into()).spawn(move || serve(worker, stream, host_connection));
                }
            }
            None => {
                if relay.is_none() {
                    thread::sleep(Duration::from_millis(200));
                }
            }
        }
    }
    inner.end_session(SessionEndReason::TurnedOff);
    if let Some(r) = relay.take() {
        r.close();
    }
    let _ = receiver.end_activation();
    let _ = receiver.flush(&activation, now_ms());
    while inner.running.lock().unwrap_or_else(|e| e.into_inner()).is_some() {
        thread::sleep(Duration::from_millis(50));
    }
    let held = receiver.store.read().input_held;
    let mut status = inner.status.lock().unwrap_or_else(|e| e.into_inner());
    let notice = status.notice.take();
    *status = Status { phase: Phase::Off, session: None, input_held: held, watchers: 0, phone_watching: false, notice };
}

fn apply(inner: &Inner, command: &Command) -> Outcome {
    let running = inner.running.lock().unwrap_or_else(|e| e.into_inner());
    let current = running.as_ref().map(|r| (r.session.channel_id.clone(), r.session.controller_enrollment_id.clone()));
    drop(running);
    match command.action {
        Action::End => match (&current, &command.expected_session_id) {
            (Some((channel, _)), Some(expected)) if channel == expected => {
                inner.end_session(SessionEndReason::EndedAtMac);
                Outcome::Ended
            }
            _ => Outcome::NothingToDo,
        },
        Action::TurnOff => {
            inner.end_session(SessionEndReason::TurnedOffFromDevice);
            Outcome::TurnedOff
        }
        Action::Revoke => {
            let Some(target) = &command.target_enrollment_id else { return Outcome::Refused };
            if inner.receiver.deny(target).is_err() {
                return Outcome::Refused;
            }
            if current.as_ref().is_some_and(|(_, who)| who == target) {
                inner.end_session(SessionEndReason::Revoked);
            }
            Outcome::Revoked
        }
    }
}

/// Every 20 s: the running controller must still be admitted (directory, denial, a phone's use session).
fn recheck(inner: &Inner) {
    let (controller, use_session) = {
        let running = inner.running.lock().unwrap_or_else(|e| e.into_inner());
        let Some(r) = running.as_ref() else { return };
        (r.session.controller_enrollment_id.clone(), r.use_session.clone())
    };
    if inner.is_refused(&controller) {
        inner.end_session(SessionEndReason::Revoked);
        return;
    }
    let now = now_ms();
    let Some(member) = inner.receiver.member(&controller, now) else {
        inner.end_session(SessionEndReason::Revoked);
        return;
    };
    if inner.receiver.admits(&member, use_session.as_ref(), now).is_err() {
        inner.end_session(SessionEndReason::Revoked);
    }
}

/// The connection notice to this PC's QR phones (`ScreenService.accept` → `push.notify(admission)`).
fn notify_admission(inner: &Inner, admission: &HostAdmission) {
    if let Some(phones) = &inner.phones {
        if let Some(message) = phones.connection_event(admission, now_ms()) {
            phones.send(message);
        }
    }
}

/// The QR phones' push round every 30 s (`ScreenPush.started`): it feeds rule ② and applies their remote commands.
/// Liveness that stops (no answered round for 90 s) closes rule ② by itself; the control loop then ends the session.
fn phone_loop(inner: Arc<Inner>) {
    let Some(phones) = inner.phones.clone() else { return };
    let mut next = Instant::now();
    while !inner.stop.load(Ordering::SeqCst) && !inner.remote_off.load(Ordering::SeqCst) {
        if Instant::now() >= next {
            next = Instant::now() + push::ROUND_INTERVAL;
            let now = now_ms();
            let _ = phones.round(&mut |command| inner.phone_command(&phones, command, now), now);
        }
        thread::sleep(Duration::from_millis(100));
    }
    // The results of a remote 「끄기」 still reach the phone.
    phones.deliver(now_ms());
}

fn open_relay(inner: &Arc<Inner>) -> Option<RelayConnection> {
    let own = inner.receiver.own()?;
    let receiver = inner.receiver.clone();
    let tickets: TicketProvider = Box::new(move |connection| receiver.ticket(connection, now_ms()));
    (inner.opener)(&own, tickets).ok()
}

fn serve(inner: Arc<Inner>, stream: RelayStream, host_connection: String) {
    let wait = Duration::from_secs(5);
    let Some(own) = inner.receiver.own() else { return stream.cancel() };
    let Ok(Some(hello)) = stream.receive(wait) else { return stream.cancel() };
    let Some(binding) = stream.peer_connection().and_then(|peer| Binding::new(&stream.channel, &peer, &host_connection).ok()) else {
        return stream.cancel();
    };
    let Ok(responder) = HostHandshake::new(&inner.receiver.authority, &own, &*inner.receiver.signer, &inner.replay) else { return stream.cancel() };
    let receiver = inner.receiver.clone();
    let refusing = inner.clone();
    let admits = move |c: &Authorization, s: Option<&UseSession>| {
        if refusing.is_refused(&c.enrollment_id) {
            return Err(AccessError::Service("SCREEN_REVOKED_FROM_PHONE".into()));
        }
        receiver.admits(c, s, now_ms())
    };
    let Ok((answer, pending)) = responder.respond(&hello, binding, &admits, now_ms()) else { return stream.cancel() };
    if stream.send(&answer).is_err() {
        return stream.cancel();
    }
    let Ok(Some(finish)) = stream.receive(wait) else { return stream.cancel() };
    let Ok((channel, admission)) = pending.confirm(&finish, now_ms()) else { return stream.cancel() };
    if !inner.watched() || inner.is_refused(&admission.controller.enrollment_id) || inner.remote_off.load(Ordering::SeqCst) {
        return stream.cancel();
    }
    stream.set_max_frame(crate::relay::MAXIMUM_FRAME);
    run_session(&inner, Arc::new(stream), channel, admission);
}

fn run_session(inner: &Arc<Inner>, link: Arc<dyn FrameLink>, channel: crate::channel::SecureChannel, admission: HostAdmission) {
    let physical = inner.platform.physical();
    let monitor = physical.snapshot().available;
    let plan = Plan::decide(&admission, inner.watched(), monitor);
    let Ok(screen) = inner.platform.screen(0) else {
        link.cancel();
        return;
    };
    let held = inner.receiver.store.read().input_held;
    let hold = InputHold::new(if held { HoldMode::Paused } else { HoldMode::Remote });
    let authorized = Arc::new(AtomicBool::new(true));
    let input = plan.can_control.then(|| InputReceiver::new(inner.platform.injector(0), physical.clone(), hold.clone(), authorized.clone()));
    let session = Session::new(link, channel, plan.clone(), input);
    let active = ActiveSession {
        channel_id: admission.binding.channel_id.clone(),
        controller_enrollment_id: admission.controller.enrollment_id.clone(),
        controller_name: admission.controller.name.clone(),
        can_control: plan.can_control,
        mobile: admission.is_mobile(),
        since: now_ms(),
    };
    let handle = session.handle();
    let actor_ids = actor_id(&admission).into_iter().collect();
    *inner.running.lock().unwrap_or_else(|e| e.into_inner()) = Some(Running {
        session: active.clone(),
        end: Box::new(move |reason| handle.end(reason)),
        hold,
        authorized,
        use_session: admission.use_session.clone(),
        actor_ids,
    });
    inner.status.lock().unwrap_or_else(|e| e.into_inner()).session = Some(active);
    notify_admission(inner, &admission);
    if inner.stop.load(Ordering::SeqCst) || !inner.watched() {
        inner.end_session(SessionEndReason::TurnedOff);
    }
    let _ = session.run(screen);
    *inner.running.lock().unwrap_or_else(|e| e.into_inner()) = None;
    inner.status.lock().unwrap_or_else(|e| e.into_inner()).session = None;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn persisted_state_round_trips_and_refuses_an_unknown_version() {
        let mut p = Persisted { observation_sequence: 41, input_held: true, ..Default::default() };
        p.activation = Some(Activation { id: "60000000-0000-4000-8000-000000000001".into(), since: 5, enabled: false });
        p.denied.push("70000000-0000-4000-8000-000000000001".into());
        p.results.push((Envelope { payload: "cA".into(), signature: "cw".into() }, 9));
        p.pending.insert("90000000-0000-4000-8000-000000000001".into(), 77);
        assert_eq!(Persisted::from_value(&p.to_value()), Some(p.clone()));
        let mut v = p.to_value();
        v["version"] = json!(2);
        assert_eq!(Persisted::from_value(&v), None);
    }

    #[test]
    fn the_store_saves_before_it_changes_and_never_resets_an_unreadable_file() {
        let dir = std::env::temp_dir().join(format!("agentstoz-screen-store-{}", new_id()));
        let path = dir.join("receiver.json");
        let store = Store::open(Some(path.clone())).unwrap();
        store.update(|s| s.observation_sequence = 7).unwrap();
        assert_eq!(Store::open(Some(path.clone())).unwrap().read().observation_sequence, 7, "survives a restart");
        std::fs::write(&path, b"{").unwrap();
        assert!(Store::open(Some(path.clone())).is_err(), "a broken file is an error, not a fresh start at 0");
        let _ = std::fs::remove_dir_all(dir);
    }
}

/// Rule ②'s remote commands against a running session: every one only takes access away, and a phone's
/// 「이 기기 해지」 ends the connection it names exactly as the admin phone's does.
#[cfg(test)]
mod phone_command_tests {
    use super::*;
    use crate::phones::{Phone, Registry};
    use crate::push::{Action, Client, Command, Outcome as PushOutcome, PushError, Transport};
    use p256::ecdsa::signature::Signer as _;
    use p256::ecdsa::{Signature, SigningKey};

    struct Key(SigningKey);
    impl Key {
        fn new(byte: u8) -> Self {
            Key(SigningKey::from_slice(&[byte; 32]).unwrap())
        }
    }
    impl Signer for Key {
        fn public_key(&self) -> [u8; 65] {
            self.0.verifying_key().to_encoded_point(false).as_bytes().try_into().unwrap()
        }
        fn sign(&self, message: &[u8]) -> Result<[u8; 64], AccessError> {
            let s: Signature = self.0.sign(message);
            Ok(s.to_bytes().into())
        }
    }
    struct Offline;
    impl Access for Offline {
        fn send(&self, _: &AccessRequest) -> Result<Reply, AccessError> {
            Err(AccessError::Service("OFFLINE".into()))
        }
    }
    impl Transport for Offline {
        fn post(&self, _: &[u8]) -> Result<(u16, Vec<u8>), PushError> {
            Err(PushError::MalformedResponse)
        }
    }
    struct NoPlatform;
    impl Platform for NoPlatform {
        fn screen(&self, _: u8) -> Result<Box<dyn Screen>, ()> {
            Err(())
        }
        fn injector(&self, _: u8) -> Box<dyn Injector> {
            unreachable!()
        }
        fn physical(&self) -> Arc<dyn PhysicalInput> {
            unreachable!()
        }
        fn interrupted(&self) -> Option<SessionEndReason> {
            None
        }
    }

    const ON_SINCE: u64 = 1_000_000;
    const SINCE: u64 = 2_000_000;
    const COMMUNITY_PHONE: &str = "70000000-0000-4000-8000-000000000001";

    fn world() -> (Inner, Arc<PhoneWatch>, Arc<Mutex<Vec<SessionEndReason>>>, Phone, [u8; 32]) {
        let host: Arc<dyn Signer + Send + Sync> = Arc::new(Key::new(1));
        let issuer = Key::new(2);
        let authority = Authority::new("https://a.b.workers.dev", &b64(&issuer.public_key()), "10000000-0000-4000-8000-000000000001").unwrap();
        let enrollment = Enrollment { community_id: "10000000-0000-4000-8000-000000000002".into(), enrollment_id: "10000000-0000-4000-8000-000000000003".into() };
        let receiver = Arc::new(Receiver::new(authority, enrollment, host.clone(), Arc::new(Offline), Store::open(None).unwrap()));
        let registry = Arc::new(Registry::open(None, host.clone()).unwrap());
        let phone = Phone { public_key: Key::new(3).public_key(), name: "QR 폰".into(), model: "iPhone16,2".into(), attestation_key_id: vec![7; 32], registered_at: 10, last_connected_at: None };
        registry.add(phone.clone()).unwrap();
        let phones = Arc::new(PhoneWatch::new(registry, Client { transport: Box::new(Offline) }, host, "PC"));
        let inner = Inner {
            receiver,
            platform: Arc::new(NoPlatform),
            opener: Box::new(|_, _| Err(AccessError::Service("TEST".into()))),
            stop: AtomicBool::new(false),
            status: Mutex::new(Status { phase: Phase::Ready, session: None, input_held: false, watchers: 0, phone_watching: false, notice: None }),
            running: Mutex::new(None),
            replay: NonceCache::default(),
            witness_until: Mutex::new(None),
            phones: Some(phones.clone()),
            refused: Mutex::new(HashSet::new()),
            on_since: ON_SINCE,
            remote_off: AtomicBool::new(false),
        };
        let ended = Arc::new(Mutex::new(Vec::new()));
        let record = ended.clone();
        let actor = crate::sha256(&Key::new(4).public_key()); // a community phone's use-episode key
        *inner.running.lock().unwrap() = Some(Running {
            session: ActiveSession { channel_id: "c".into(), controller_enrollment_id: COMMUNITY_PHONE.into(), controller_name: "관리자 휴대폰".into(), can_control: true, mobile: true, since: SINCE },
            end: Box::new(move |reason| record.lock().unwrap().push(reason)),
            hold: InputHold::new(HoldMode::Remote),
            authorized: Arc::new(AtomicBool::new(true)),
            use_session: None,
            actor_ids: vec![actor],
        });
        (inner, phones, ended, phone, actor)
    }

    fn command(phone: &Phone, action: Action, issued_at: u64) -> Command {
        Command { mac_fingerprint: crate::sha256(&Key::new(1).public_key()), device_key: phone.public_key, action, issued_at, nonce: [9; 16] }
    }

    #[test]
    fn revoking_the_connected_device_ends_the_session_and_refuses_it_until_turned_off() {
        let (inner, phones, ended, phone, _) = world();
        assert_eq!(inner.phone_command(&phones, &command(&phone, Action::RevokeConnected, SINCE + 5), SINCE + 6), PushOutcome::Applied);
        assert_eq!(*ended.lock().unwrap(), vec![SessionEndReason::Revoked]);
        assert!(inner.is_refused(COMMUNITY_PHONE), "admission and the 20 s recheck refuse it from now on");
        assert!(!inner.running.lock().unwrap().as_ref().unwrap().authorized.load(Ordering::SeqCst), "input stops at once");
    }

    #[test]
    fn revoking_a_device_named_by_a_notification_ends_that_connection() {
        let (inner, phones, ended, phone, actor) = world();
        assert_eq!(inner.phone_command(&phones, &command(&phone, Action::RevokeDevice(actor), SINCE + 5), SINCE + 6), PushOutcome::Applied);
        assert_eq!(*ended.lock().unwrap(), vec![SessionEndReason::Revoked]);
        assert!(inner.is_refused(COMMUNITY_PHONE));
    }

    #[test]
    fn revoking_a_qr_phone_removes_its_registration() {
        let (inner, phones, ended, phone, _) = world();
        assert_eq!(inner.phone_command(&phones, &command(&phone, Action::RevokeDevice(phone.id()), SINCE + 5), SINCE + 6), PushOutcome::Applied);
        assert!(phones.registry.list().is_empty());
        assert!(ended.lock().unwrap().is_empty(), "the community connection is not this phone");
    }

    #[test]
    fn a_command_from_before_the_session_does_not_reach_it() {
        let (inner, phones, ended, phone, _) = world();
        let stale = SINCE - push::SKEW_MS - 1;
        assert_eq!(inner.phone_command(&phones, &command(&phone, Action::RevokeConnected, stale), SINCE + 6), PushOutcome::Superseded);
        assert_eq!(inner.phone_command(&phones, &command(&phone, Action::EndSession, stale), SINCE + 6), PushOutcome::Superseded);
        assert!(ended.lock().unwrap().is_empty());
    }

    #[test]
    fn end_and_turn_off_take_access_away() {
        let (inner, phones, ended, phone, _) = world();
        assert_eq!(inner.phone_command(&phones, &command(&phone, Action::EndSession, SINCE + 5), SINCE + 6), PushOutcome::Applied);
        assert_eq!(inner.phone_command(&phones, &command(&phone, Action::TurnOff, SINCE + 5), SINCE + 6), PushOutcome::Applied);
        assert_eq!(*ended.lock().unwrap(), vec![SessionEndReason::EndedAtMac, SessionEndReason::TurnedOffFromDevice]);
        assert!(inner.remote_off.load(Ordering::SeqCst), "the control loop stops on it");
        assert!(inner.status.lock().unwrap().notice.as_deref().unwrap().contains("QR 폰"));
    }

    #[test]
    fn a_registration_alone_is_no_watcher() {
        let (inner, _, _, _, _) = world();
        assert!(!inner.watched(), "without a fresh watching round nothing opens");
    }
}
