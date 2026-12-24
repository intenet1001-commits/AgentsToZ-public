//! One receiving session after protocol 6 (`VideoPump`, `InputReceiver`, `LocalPriority`, `SessionTimer`,
//! `HostSessionPlan` on the Mac). Platform independent: the Windows capture, encoder and SendInput sit behind
//! [`Screen`], [`Injector`] and [`PhysicalInput`], so the same pump runs against stand-ins in tests.
//!
//! Rules kept from the Mac: limits run on this host's monotonic clock; input from the other side counts as activity;
//! local input wins (remote input pauses for 3 s after the person here moves); ending releases everything held; the
//! `.close` record names the reason; ending is final.

use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use crate::channel::{RecordType, SecureChannel};
use crate::host::HostAdmission;
use crate::media::{wire_seconds, ControlMessage, InputAvailability, InputEvent, KeyboardState, MouseButton, SessionEndReason, SessionGrant, VideoFrame};
use crate::net::{Ending, RelayStream};

// MARK: - Transport

/// Whole frames to and from the other side (a relay stream, or a pipe in tests).
pub trait FrameLink: Send + Sync {
    fn send(&self, frame: &[u8]) -> Result<(), ()>;
    /// `Ok(None)` when nothing arrived in `timeout`; an error once the link has ended.
    fn receive(&self, timeout: Duration) -> Result<Option<Vec<u8>>, ()>;
    fn cancel(&self);
}

impl FrameLink for RelayStream {
    fn send(&self, frame: &[u8]) -> Result<(), ()> {
        RelayStream::send(self, frame).map_err(|_| ())
    }
    fn receive(&self, timeout: Duration) -> Result<Option<Vec<u8>>, ()> {
        RelayStream::receive(self, timeout).map_err(|_: Ending| ())
    }
    fn cancel(&self) {
        RelayStream::cancel(self)
    }
}

// MARK: - Platform

/// The captured, encoded screen. Owned by the session's video thread.
pub trait Screen: Send {
    /// How many displays may be chosen (1...16) and which one is shown, from 0.
    fn displays(&self) -> (u8, u8);
    /// Shows display `index`; an index past the end changes nothing. Returns the new choice.
    fn select(&mut self, index: u8) -> Result<(u8, u8), ()>;
    fn request_keyframe(&mut self);
    /// The next encoded frame, `Ok(None)` when none came within `timeout`, an error when capture failed for good.
    fn next(&mut self, timeout: Duration) -> Result<Option<VideoFrame>, ()>;
    /// 1 saver, 2 balanced, 3 sharp (`ScreenVideoQuality`).
    fn set_quality(&mut self, quality: u8);
    fn set_cursor_visible(&mut self, visible: bool);
}

/// Posts admitted input to this computer. Called only under the session's input lock.
pub trait Injector: Send {
    fn inject(&mut self, event: &InputEvent);
    /// The display the other side now sees (pointer fractions map onto it).
    fn set_display(&mut self, index: u8);
    /// The real pointer on the shared display, quantized to 16 bits per axis.
    fn pointer_position(&self) -> Option<(u16, u16)>;
}

/// The person at this computer, as a passive monitor sees them (never including this session's injected events).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PhysicalSnapshot {
    pub available: bool,
    pub last_event: Option<Instant>,
    pub held: bool,
    pub secure_input: bool,
    pub held_at_host: bool,
}

pub trait PhysicalInput: Send + Sync {
    fn snapshot(&self) -> PhysicalSnapshot;
}

// MARK: - The person's hold (「직접 하기」·「보기만」)

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HoldMode {
    Remote,
    Paused,
    ViewOnly,
}

/// The host's hold on one session's remote input (`ScreenSessionInputHold`): paused reads as the person holding
/// input, view-only as input protection gone for the rest of the session.
#[derive(Debug)]
pub struct InputHold(Mutex<HoldMode>);

impl InputHold {
    pub fn new(mode: HoldMode) -> Arc<Self> {
        Arc::new(InputHold(Mutex::new(mode)))
    }
    pub fn mode(&self) -> HoldMode {
        *self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
    pub fn pause(&self) {
        let mut m = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if *m == HoldMode::Remote {
            *m = HoldMode::Paused;
        }
    }
    pub fn lower_to_view(&self) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = HoldMode::ViewOnly;
    }
    /// 「다시 넘기기」: only from paused. The caller has already confirmed the owner (Windows Hello).
    pub fn resume(&self) -> bool {
        let mut m = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if *m != HoldMode::Paused {
            return false;
        }
        *m = HoldMode::Remote;
        true
    }
    pub fn apply(&self, mut s: PhysicalSnapshot) -> PhysicalSnapshot {
        match self.mode() {
            HoldMode::Remote => {}
            HoldMode::Paused => {
                s.held = true;
                s.held_at_host = true;
            }
            HoldMode::ViewOnly => s.available = false,
        }
        s
    }
}

// MARK: - Plan

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    pub idle: Duration,
    pub maximum: Option<Duration>,
}

const HOUR: Duration = Duration::from_secs(3600);

impl Limits {
    /// A phone: one hour without input, no wall-clock limit (`SessionLimits.standard`).
    pub const STANDARD: Limits = Limits { idle: HOUR, maximum: None };
    /// A desktop controller (`ScreenControllerPolicy.sessionLimits`): control idles out after 60 minutes and lasts at
    /// most 8 hours; a view-only session ends 60 minutes after it began.
    pub fn controller(can_control: bool) -> Limits {
        if can_control {
            Limits { idle: HOUR, maximum: Some(HOUR * 8) }
        } else {
            Limits { idle: HOUR, maximum: Some(HOUR) }
        }
    }
}

/// Everything a session is decided with before it starts (`HostSessionPlan`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plan {
    pub can_control: bool,
    pub limits: Limits,
    /// Told to a desktop controller; a phone's session derives it from whether input flows.
    pub grant: Option<SessionGrant>,
    /// Why a controller granted control only watches.
    pub view_only_reason: Option<InputAvailability>,
}

impl Plan {
    /// The Mac's rules: a phone controls when its admission allows it; a desktop controller is granted control only
    /// when its admission allows it *and* both certificates carry `screen.desktop-trust` *and* the watcher gate is open.
    /// Input also needs this host's own input protection (`input_monitor`).
    pub fn decide(admission: &HostAdmission, watched: bool, input_monitor: bool) -> Plan {
        if admission.is_mobile() {
            return Plan { can_control: input_monitor && admission.can_control, limits: Limits::STANDARD, grant: None, view_only_reason: None };
        }
        let grant = if admission.can_control { SessionGrant::Control } else { SessionGrant::View };
        let open = admission.desktop_trust && watched;
        let can_control = grant == SessionGrant::Control && open && input_monitor;
        let reason = if grant != SessionGrant::Control || can_control {
            None
        } else if !admission.desktop_trust {
            Some(InputAvailability::ControlNotInThisBuild)
        } else if !watched {
            Some(InputAvailability::NotificationsUnconfirmed)
        } else {
            Some(InputAvailability::PermissionsRequired)
        };
        Plan { can_control, limits: Limits::controller(can_control), grant: Some(grant), view_only_reason: reason }
    }

    fn availability_without_input(&self) -> InputAvailability {
        if self.grant == Some(SessionGrant::View) {
            return InputAvailability::ViewOnly;
        }
        match self.view_only_reason {
            Some(r) if r != InputAvailability::Ready => r,
            _ => InputAvailability::ViewOnly,
        }
    }
}

// MARK: - Input admission

struct TokenBucket {
    per_second: f64,
    burst: f64,
    tokens: f64,
    last: Option<Instant>,
}

impl TokenBucket {
    fn new(per_second: f64, burst: f64) -> Self {
        TokenBucket { per_second, burst, tokens: burst, last: None }
    }
    fn admit(&mut self, now: Instant) -> bool {
        if let Some(last) = self.last {
            self.tokens = self.burst.min(self.tokens + now.saturating_duration_since(last).as_secs_f64() * self.per_second);
        }
        self.last = Some(now);
        if self.tokens < 1.0 {
            return false;
        }
        self.tokens -= 1.0;
        true
    }
}

/// What the other side holds down, so ending releases it (SR-16).
#[derive(Default)]
struct Held {
    keys: BTreeSet<u16>,
    buttons: BTreeSet<MouseButton>,
}

impl Held {
    fn is_release(&self, e: &InputEvent) -> bool {
        match e {
            InputEvent::Key { code, down: false, .. } => self.keys.contains(code),
            InputEvent::Button { button, down: false } => self.buttons.contains(button),
            _ => false,
        }
    }
    fn record(&mut self, e: &InputEvent) {
        match e {
            InputEvent::Key { code, down, .. } => {
                if *down {
                    self.keys.insert(*code);
                } else {
                    self.keys.remove(code);
                }
            }
            InputEvent::Button { button, down } => {
                if *down {
                    self.buttons.insert(*button);
                } else {
                    self.buttons.remove(button);
                }
            }
            _ => {}
        }
    }
    /// Buttons first, then keys.
    fn release_all(&mut self) -> Vec<InputEvent> {
        let mut out: Vec<InputEvent> = self.buttons.iter().map(|&button| InputEvent::Button { button, down: false }).collect();
        out.extend(self.keys.iter().map(|&code| InputEvent::Key { code, down: false, modifiers: 0 }));
        self.keys.clear();
        self.buttons.clear();
        out
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Change {
    Paused,
    Resumed,
}

/// Local input wins (`LocalPriority.updatePhysical`): remote input pauses while the person here is active, holds a
/// key or button, has secure input, has held input at the host bar, or the monitor is unavailable.
struct LocalPriority {
    window: Duration,
    paused: bool,
    availability: InputAvailability,
    held_at_host: bool,
    last_local: Option<Instant>,
}

impl LocalPriority {
    fn new() -> Self {
        LocalPriority { window: Duration::from_secs(3), paused: false, availability: InputAvailability::Ready, held_at_host: false, last_local: None }
    }
    fn update(&mut self, s: PhysicalSnapshot, now: Instant) -> Option<Change> {
        self.held_at_host = s.held_at_host;
        if let Some(event) = s.last_event {
            if event <= now && self.last_local.is_none_or(|l| event > l) {
                self.last_local = Some(event);
            }
        }
        let recent = self.last_local.is_some_and(|l| now < l + self.window);
        self.availability = if !s.available {
            InputAvailability::MonitorUnavailable
        } else if s.secure_input {
            InputAvailability::SecureInput
        } else if s.held_at_host || s.held || recent {
            InputAvailability::LocalActivity
        } else {
            InputAvailability::Ready
        };
        let pause = self.availability != InputAvailability::Ready;
        let change = match (self.paused, pause) {
            (false, true) => Some(Change::Paused),
            (true, false) => Some(Change::Resumed),
            _ => None,
        };
        self.paused = pause;
        change
    }
}

/// The host's one entry point for remote input (`InputReceiver`). Every injection happens under one lock, so a release
/// can never be overtaken by a press admitted just before it.
pub struct InputReceiver {
    state: Mutex<ReceiverState>,
    physical: Arc<dyn PhysicalInput>,
    hold: Arc<InputHold>,
    /// Cleared when the controller's trust or admission lapses mid-session: nothing more is injected.
    authorized: Arc<AtomicBool>,
}

struct ReceiverState {
    injector: Box<dyn Injector>,
    limiter: TokenBucket,
    held: Held,
    priority: LocalPriority,
    finished: bool,
    pending: Option<Change>,
    last_text_return: u32,
}

impl ReceiverState {
    fn release(&mut self) {
        for e in self.held.release_all() {
            self.injector.inject(&e);
        }
    }
}

impl InputReceiver {
    pub fn new(injector: Box<dyn Injector>, physical: Arc<dyn PhysicalInput>, hold: Arc<InputHold>, authorized: Arc<AtomicBool>) -> Self {
        InputReceiver {
            state: Mutex::new(ReceiverState {
                injector,
                limiter: TokenBucket::new(240.0, 480.0),
                held: Held::default(),
                priority: LocalPriority::new(),
                finished: false,
                pending: None,
                last_text_return: 0,
            }),
            physical,
            hold,
            authorized,
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, ReceiverState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn observe(&self, s: &mut ReceiverState, now: Instant) {
        let snapshot = self.hold.apply(self.physical.snapshot());
        if let Some(change) = s.priority.update(snapshot, now) {
            s.pending = Some(change);
            if change == Change::Paused {
                s.release();
            }
        }
    }

    /// Admits and injects one event. Returns a `textAndReturnResult` to send, if the event was one.
    pub fn receive(&self, event: InputEvent, now: Instant) -> Option<(u32, u8)> {
        let mut s = self.lock();
        self.observe(&mut s, now);
        let authorized = self.authorized.load(Ordering::SeqCst);
        if let InputEvent::TextAndReturn { id, text } = &event {
            if *id <= s.last_text_return {
                return Some((*id, 2)); // unknown: never replay an uncertain request
            }
            s.last_text_return = *id;
            if s.finished || s.priority.paused || !authorized || !s.limiter.admit(now) {
                return Some((*id, 1));
            }
            s.release();
            s.injector.inject(&InputEvent::Text(text.clone()));
            s.injector.inject(&InputEvent::Key { code: 0x24, down: true, modifiers: 0 });
            s.injector.inject(&InputEvent::Key { code: 0x24, down: false, modifiers: 0 });
            return Some((*id, 0));
        }
        let release = s.held.is_release(&event);
        if s.finished || (!release && (s.priority.paused || !authorized || !s.limiter.admit(now))) {
            return None;
        }
        s.held.record(&event);
        s.injector.inject(&event);
        None
    }

    /// Re-reads the person's input; returns the change to tell the other side.
    pub fn check(&self, now: Instant) -> Option<Change> {
        let mut s = self.lock();
        if s.finished {
            return None;
        }
        self.observe(&mut s, now);
        s.pending.take()
    }

    pub fn availability(&self) -> InputAvailability {
        self.lock().priority.availability
    }
    pub fn held_at_host(&self) -> bool {
        self.lock().priority.held_at_host
    }
    pub fn pointer_position(&self) -> Option<(u16, u16)> {
        self.lock().injector.pointer_position()
    }
    pub fn set_display(&self, index: u8) {
        let mut s = self.lock();
        s.release();
        s.injector.set_display(index);
    }
    /// Lets go of everything held and refuses all later input.
    pub fn finish(&self) {
        let mut s = self.lock();
        s.finished = true;
        s.release();
    }
}

// MARK: - The pump

enum VideoCommand {
    Keyframe,
    Select(Option<u8>),
    Quality(u8),
    Cursor(bool),
}

struct Shared {
    link: Arc<dyn FrameLink>,
    channel: Mutex<SecureChannel>,
    send_lock: Mutex<()>,
    reason: Mutex<Option<SessionEndReason>>,
    over: AtomicBool,
}

impl Shared {
    fn send(&self, t: RecordType, payload: &[u8]) -> Result<(), ()> {
        let _order = self.send_lock.lock().unwrap_or_else(|e| e.into_inner());
        if self.over.load(Ordering::SeqCst) && t != RecordType::Close {
            return Err(());
        }
        let record = self.channel.lock().unwrap_or_else(|e| e.into_inner()).seal(t, payload).map_err(|_| ())?;
        self.link.send(&record)
    }
    fn control(&self, m: ControlMessage) -> Result<(), ()> {
        self.send(RecordType::Control, &m.encoded())
    }
}

/// Lets other threads end a running session (lock, sleep, user switch, a remote stop, a lapsed admission).
#[derive(Clone)]
pub struct SessionHandle {
    shared: Arc<Shared>,
    started: Instant,
}

impl SessionHandle {
    /// Asks the session to end with `reason`. Only the first reason counts.
    pub fn end(&self, reason: SessionEndReason) {
        let mut r = self.shared.reason.lock().unwrap_or_else(|e| e.into_inner());
        if r.is_none() {
            *r = Some(reason);
        }
    }
    pub fn is_over(&self) -> bool {
        self.shared.over.load(Ordering::SeqCst)
    }
    pub fn started(&self) -> Instant {
        self.started
    }
}

/// Why the session stopped: the host's reason, the other side's goodbye (`None`), or a failure.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Ended(SessionEndReason),
    PeerLeft,
    Failed,
}

pub struct Session {
    shared: Arc<Shared>,
    plan: Plan,
    input: Option<Arc<InputReceiver>>,
    started: Instant,
}

const POLL: Duration = Duration::from_millis(100);

impl Session {
    /// `input` is given only when the plan lets this session control; otherwise its input is read and dropped.
    pub fn new(link: Arc<dyn FrameLink>, channel: SecureChannel, plan: Plan, input: Option<InputReceiver>) -> Self {
        let input = if plan.can_control { input.map(Arc::new) } else { None };
        Session {
            shared: Arc::new(Shared { link, channel: Mutex::new(channel), send_lock: Mutex::new(()), reason: Mutex::new(None), over: AtomicBool::new(false) }),
            plan,
            input,
            started: Instant::now(),
        }
    }

    pub fn handle(&self) -> SessionHandle {
        SessionHandle { shared: self.shared.clone(), started: self.started }
    }

    /// Runs until the session ends; blocks the calling thread. `screen` moves to the video thread.
    pub fn run(self, mut screen: Box<dyn Screen>) -> Outcome {
        let shared = self.shared.clone();
        let input = self.input.clone();
        let plan = self.plan.clone();
        let mut last_input = Instant::now();
        let started = self.started;
        let deadline = |last: Instant| {
            let idle = last + plan.limits.idle;
            match plan.limits.maximum {
                Some(max) if started + max <= idle => (started + max, SessionEndReason::TimeLimit),
                _ => (idle, SessionEndReason::Idle),
            }
        };

        // The start: limits and grant, input availability, the pointer, the displays.
        let initial = match &input {
            Some(i) => {
                let _ = i.check(Instant::now());
                i.availability()
            }
            None => plan.availability_without_input(),
        };
        let initial_hold = input.as_ref().is_some_and(|i| i.held_at_host());
        let grant = plan.grant.unwrap_or(if input.is_some() { SessionGrant::Control } else { SessionGrant::View });
        let opening = (|| {
            shared.control(ControlMessage::SessionLimits {
                grant,
                idle: wire_seconds(plan.limits.idle),
                maximum: plan.limits.maximum.map_or(0, wire_seconds),
            })?;
            shared.control(ControlMessage::InputAvailability(initial))?;
            if initial_hold {
                shared.control(ControlMessage::InputHeldAtMac(true))?;
            }
            if let Some((x, y)) = input.as_ref().and_then(|i| i.pointer_position()) {
                shared.control(ControlMessage::PointerPosition { x, y })?;
            }
            if initial != InputAvailability::Ready {
                shared.control(ControlMessage::RemoteInputPaused)?;
            }
            let (count, current) = screen.displays();
            shared.control(ControlMessage::Displays { count, current })
        })();
        if opening.is_err() {
            return self.finish(Outcome::Failed);
        }

        // Video: its own thread, so a slow network never stalls input.
        let (commands, inbox): (Sender<VideoCommand>, Receiver<VideoCommand>) = mpsc::channel();
        let video_shared = shared.clone();
        let video_input = input.clone();
        let video = thread::Builder::new()
            .name("agentstoz-screen-video".into())
            .spawn(move || {
                while !video_shared.over.load(Ordering::SeqCst) {
                    while let Ok(command) = inbox.try_recv() {
                        match command {
                            VideoCommand::Keyframe => screen.request_keyframe(),
                            VideoCommand::Quality(q) => {
                                screen.set_quality(q);
                                let _ = video_shared.control(ControlMessage::VideoQuality(q));
                            }
                            VideoCommand::Cursor(visible) => screen.set_cursor_visible(visible),
                            VideoCommand::Select(index) => {
                                let (count, current) = screen.displays();
                                let next = index.unwrap_or(((current as usize + 1) % count.max(1) as usize) as u8);
                                match screen.select(next) {
                                    Ok((count, current)) => {
                                        if let Some(i) = &video_input {
                                            i.set_display(current);
                                        }
                                        let _ = video_shared.control(ControlMessage::Displays { count, current });
                                        if let Some((x, y)) = video_input.as_ref().and_then(|i| i.pointer_position()) {
                                            let _ = video_shared.control(ControlMessage::PointerPosition { x, y });
                                        }
                                    }
                                    Err(()) => return Err(SessionEndReason::EndedAtMac),
                                }
                            }
                        }
                    }
                    match screen.next(Duration::from_millis(50)) {
                        Ok(Some(frame)) => {
                            if video_shared.send(RecordType::Video, &frame.encoded()).is_err() {
                                return Ok(());
                            }
                        }
                        Ok(None) => {}
                        Err(()) => return Err(SessionEndReason::CaptureUnavailable),
                    }
                }
                Ok(())
            })
            .expect("a thread starts");

        let mut previous_availability = initial;
        let mut previous_hold = initial_hold;
        let mut last_check = Instant::now();
        let outcome = loop {
            if let Some(reason) = *shared.reason.lock().unwrap_or_else(|e| e.into_inner()) {
                break Outcome::Ended(reason);
            }
            if video.is_finished() {
                break Outcome::Ended(SessionEndReason::CaptureUnavailable);
            }
            let now = Instant::now();
            let (at, why) = deadline(last_input);
            if now >= at {
                break Outcome::Ended(why);
            }
            if let Some(i) = &input {
                if now.duration_since(last_check) >= Duration::from_millis(250) {
                    last_check = now;
                    let change = i.check(now);
                    let availability = i.availability();
                    let sent = (|| {
                        if availability != previous_availability {
                            shared.control(ControlMessage::InputAvailability(availability))?;
                            previous_availability = availability;
                        }
                        let held = i.held_at_host();
                        if held != previous_hold {
                            shared.control(ControlMessage::InputHeldAtMac(held))?;
                            previous_hold = held;
                        }
                        if change == Some(Change::Resumed) {
                            if let Some((x, y)) = i.pointer_position() {
                                shared.control(ControlMessage::PointerPosition { x, y })?;
                            }
                        }
                        match change {
                            Some(Change::Paused) => shared.control(ControlMessage::RemoteInputPaused),
                            Some(Change::Resumed) => shared.control(ControlMessage::RemoteInputResumed),
                            None => Ok(()),
                        }
                    })();
                    if sent.is_err() {
                        break Outcome::Failed;
                    }
                }
            }
            let record = match shared.link.receive(POLL) {
                Ok(Some(r)) => r,
                Ok(None) => continue,
                Err(()) => break Outcome::Failed,
            };
            let opened = shared.channel.lock().unwrap_or_else(|e| e.into_inner()).open(&record);
            let Ok((kind, payload)) = opened else { break Outcome::Failed };
            match kind {
                RecordType::Close => break Outcome::PeerLeft,
                RecordType::Video => break Outcome::Failed,
                RecordType::Input => {
                    last_input = Instant::now();
                    let Ok(event) = InputEvent::decode(&payload) else { break Outcome::Failed };
                    let reply = match (&input, &event) {
                        (Some(i), _) => i.receive(event, last_input),
                        (None, InputEvent::TextAndReturn { id, .. }) => Some((*id, 1)),
                        (None, _) => None,
                    };
                    if let Some((id, result)) = reply {
                        if shared.control(ControlMessage::TextAndReturnResult { id, result }).is_err() {
                            break Outcome::Failed;
                        }
                    }
                }
                RecordType::Control => {
                    let Ok(message) = ControlMessage::decode(&payload) else { break Outcome::Failed };
                    if message.sender() != crate::media::Sender::Device {
                        break Outcome::Failed;
                    }
                    let activity = !matches!(message, ControlMessage::RequestKeyframe | ControlMessage::TurnOff | ControlMessage::UnenrollSelf);
                    if activity {
                        last_input = Instant::now();
                    }
                    let sent = match message {
                        ControlMessage::RequestKeyframe => commands.send(VideoCommand::Keyframe).map_err(|_| ()),
                        ControlMessage::NextDisplay => commands.send(VideoCommand::Select(None)).map_err(|_| ()),
                        ControlMessage::SelectDisplay(i) => commands.send(VideoCommand::Select(Some(i))).map_err(|_| ()),
                        ControlMessage::HideCursor => commands.send(VideoCommand::Cursor(false)).map_err(|_| ()),
                        ControlMessage::ShowCursor => commands.send(VideoCommand::Cursor(true)).map_err(|_| ()),
                        ControlMessage::SetVideoQuality(q) => commands.send(VideoCommand::Quality(q)).map_err(|_| ()),
                        // A community session may neither turn this host off nor remove a registration (the Mac passes
                        // neither feature for `access != nil`): the request changes nothing.
                        ControlMessage::TurnOff | ControlMessage::UnenrollSelf => Ok(()),
                        // No input-source or Spaces control on Windows yet: answered as unavailable, never applied.
                        ControlMessage::KeyboardAction { id, .. } => shared.control(ControlMessage::KeyboardState {
                            id,
                            state: KeyboardState { language: 0, caps_lock: false, can_select_latin: false, can_select_korean: false },
                            result: if input.is_some() { 2 } else { 3 },
                        }),
                        ControlMessage::NavigateSpace(action) => {
                            shared.control(ControlMessage::SpaceResult { action, result: if input.is_some() { 2 } else { 3 } })
                        }
                        _ => Err(()),
                    };
                    if sent.is_err() {
                        break Outcome::Failed;
                    }
                }
            }
        };
        let outcome = match outcome {
            Outcome::Ended(_) | Outcome::PeerLeft | Outcome::Failed => outcome,
        };
        let finished = self.finish(outcome);
        let _ = video.join();
        finished
    }

    /// Releases input, says goodbye with the reason (at most one second) and closes the link.
    fn finish(&self, outcome: Outcome) -> Outcome {
        if let Some(i) = &self.input {
            i.finish();
        }
        if let Outcome::Ended(reason) = outcome {
            let shared = self.shared.clone();
            let (done, wait) = mpsc::channel();
            thread::spawn(move || {
                let _ = shared.send(RecordType::Close, &reason.close_payload());
                let _ = done.send(());
            });
            let _ = wait.recv_timeout(Duration::from_secs(1));
        }
        self.shared.over.store(true, Ordering::SeqCst);
        self.shared.link.cancel();
        outcome
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::access::{DeviceKind, Envelope};
    use crate::channel::Role;
    use crate::host::Binding;
    use crate::media::modifiers;
    use std::collections::VecDeque;
    use std::sync::Condvar;

    /// Two in-memory ends of a frame pipe.
    pub(crate) struct Pipe {
        inbox: Mutex<VecDeque<Vec<u8>>>,
        ready: Condvar,
        peer: Mutex<Option<Arc<Pipe>>>,
        closed: AtomicBool,
    }
    impl Pipe {
        pub(crate) fn pair() -> (Arc<Pipe>, Arc<Pipe>) {
            let mk = || Arc::new(Pipe { inbox: Mutex::new(VecDeque::new()), ready: Condvar::new(), peer: Mutex::new(None), closed: AtomicBool::new(false) });
            let (a, b) = (mk(), mk());
            *a.peer.lock().unwrap() = Some(b.clone());
            *b.peer.lock().unwrap() = Some(a.clone());
            (a, b)
        }
    }
    impl FrameLink for Pipe {
        fn send(&self, frame: &[u8]) -> Result<(), ()> {
            if self.closed.load(Ordering::SeqCst) {
                return Err(());
            }
            let peer = self.peer.lock().unwrap().clone().ok_or(())?;
            peer.inbox.lock().unwrap().push_back(frame.to_vec());
            peer.ready.notify_all();
            Ok(())
        }
        fn receive(&self, timeout: Duration) -> Result<Option<Vec<u8>>, ()> {
            let mut inbox = self.inbox.lock().unwrap();
            if inbox.is_empty() {
                inbox = self.ready.wait_timeout(inbox, timeout).unwrap().0;
            }
            match inbox.pop_front() {
                Some(f) => Ok(Some(f)),
                None if self.closed.load(Ordering::SeqCst) => Err(()),
                None => Ok(None),
            }
        }
        fn cancel(&self) {
            self.closed.store(true, Ordering::SeqCst);
            if let Some(p) = self.peer.lock().unwrap().clone() {
                p.closed.store(true, Ordering::SeqCst);
                p.ready.notify_all();
            }
        }
    }

    pub(crate) struct FakeScreen {
        pub frames: u64,
        pub keyframe_asked: Arc<AtomicBool>,
    }
    impl Screen for FakeScreen {
        fn displays(&self) -> (u8, u8) {
            (2, 0)
        }
        fn select(&mut self, index: u8) -> Result<(u8, u8), ()> {
            Ok((2, index.min(1)))
        }
        fn request_keyframe(&mut self) {
            self.keyframe_asked.store(true, Ordering::SeqCst);
        }
        fn next(&mut self, timeout: Duration) -> Result<Option<VideoFrame>, ()> {
            if self.frames == 0 {
                thread::sleep(timeout);
                return Ok(None);
            }
            self.frames -= 1;
            let key = self.frames % 3 == 2;
            let sets = if key { vec![vec![0x67, 0x42, 0xc0, 0x1f], vec![0x68, 0xce, 0x3c, 0x80]] } else { vec![] };
            Ok(Some(VideoFrame::new(key, self.frames, sets, vec![0, 0, 0, 2, if key { 0x65 } else { 0x41 }, 1]).unwrap()))
        }
        fn set_quality(&mut self, _: u8) {}
        fn set_cursor_visible(&mut self, _: bool) {}
    }

    pub(crate) struct Recorder(pub Arc<Mutex<Vec<InputEvent>>>);
    impl Injector for Recorder {
        fn inject(&mut self, e: &InputEvent) {
            self.0.lock().unwrap().push(e.clone());
        }
        fn set_display(&mut self, _: u8) {}
        fn pointer_position(&self) -> Option<(u16, u16)> {
            Some((100, 200))
        }
    }

    pub(crate) struct Idle(pub Mutex<PhysicalSnapshot>);
    impl PhysicalInput for Idle {
        fn snapshot(&self) -> PhysicalSnapshot {
            *self.0.lock().unwrap()
        }
    }
    pub(crate) fn quiet() -> PhysicalSnapshot {
        PhysicalSnapshot { available: true, last_event: None, held: false, secure_input: false, held_at_host: false }
    }

    fn admission(kind: DeviceKind, can_control: bool, trust: bool) -> HostAdmission {
        let a = crate::access::Authorization {
            version: 1,
            authentication_policy: None,
            community_id: String::new(),
            profile_id: String::new(),
            enrollment_id: String::new(),
            device_id: String::new(),
            device_kind: kind,
            name: "x".into(),
            host_public_key: String::new(),
            public_key: String::new(),
            biometric_public_key: String::new(),
            control_key: None,
            agent_device_id: None,
            capabilities: vec![],
            revision: 1,
            key_epoch: 1,
            issued_at: 0,
            expires_at: 0,
            envelope: Envelope { payload: String::new(), signature: String::new() },
        };
        HostAdmission {
            controller: a.clone(),
            receiver: a,
            use_session: None,
            binding: Binding { channel_id: String::new(), client_connection_id: String::new(), host_connection_id: String::new() },
            can_control,
            desktop_trust: trust,
        }
    }

    #[test]
    fn a_desktop_controller_controls_only_under_desktop_trust_and_a_watcher() {
        let p = Plan::decide(&admission(DeviceKind::Desktop, true, true), true, true);
        assert!(p.can_control);
        assert_eq!(p.limits, Limits { idle: HOUR, maximum: Some(HOUR * 8) });
        assert_eq!(p.grant, Some(SessionGrant::Control));
        let untrusted = Plan::decide(&admission(DeviceKind::Desktop, true, false), true, true);
        assert!(!untrusted.can_control);
        assert_eq!(untrusted.view_only_reason, Some(InputAvailability::ControlNotInThisBuild));
        assert_eq!(untrusted.limits, Limits { idle: HOUR, maximum: Some(HOUR) }, "view ends 60 minutes after it began");
        assert_eq!(Plan::decide(&admission(DeviceKind::Desktop, true, true), false, true).view_only_reason, Some(InputAvailability::NotificationsUnconfirmed));
        assert_eq!(Plan::decide(&admission(DeviceKind::Desktop, true, true), true, false).view_only_reason, Some(InputAvailability::PermissionsRequired));
        let view = Plan::decide(&admission(DeviceKind::Desktop, false, true), true, true);
        assert_eq!((view.can_control, view.grant, view.view_only_reason), (false, Some(SessionGrant::View), None));
        let phone = Plan::decide(&admission(DeviceKind::Mobile, true, false), true, true);
        assert!(phone.can_control && phone.grant.is_none());
        assert_eq!(phone.limits, Limits::STANDARD);
        assert!(!Plan::decide(&admission(DeviceKind::Mobile, false, false), true, true).can_control);
    }

    fn receiver(events: Arc<Mutex<Vec<InputEvent>>>, physical: Arc<Idle>, hold: Arc<InputHold>) -> InputReceiver {
        InputReceiver::new(Box::new(Recorder(events)), physical, hold, Arc::new(AtomicBool::new(true)))
    }

    #[test]
    fn local_input_pauses_remote_input_and_releases_what_it_held() {
        let events = Arc::new(Mutex::new(Vec::new()));
        let physical = Arc::new(Idle(Mutex::new(quiet())));
        let r = receiver(events.clone(), physical.clone(), InputHold::new(HoldMode::Remote));
        let now = Instant::now();
        r.receive(InputEvent::Key { code: 0x37, down: true, modifiers: modifiers::COMMAND }, now);
        r.receive(InputEvent::Button { button: MouseButton::Left, down: true }, now);
        physical.0.lock().unwrap().last_event = Some(now);
        assert_eq!(r.check(now), Some(Change::Paused));
        assert_eq!(r.availability(), InputAvailability::LocalActivity);
        r.receive(InputEvent::Text("x".into()), now);
        let seen = events.lock().unwrap().clone();
        assert_eq!(
            seen[2..],
            [InputEvent::Button { button: MouseButton::Left, down: false }, InputEvent::Key { code: 0x37, down: false, modifiers: 0 }],
            "released, buttons first, and nothing typed while paused"
        );
        assert_eq!(r.check(now + Duration::from_secs(4)), Some(Change::Resumed));
    }

    #[test]
    fn the_hold_pauses_until_resumed_and_view_only_never_lifts() {
        let events = Arc::new(Mutex::new(Vec::new()));
        let hold = InputHold::new(HoldMode::Paused);
        let r = receiver(events.clone(), Arc::new(Idle(Mutex::new(quiet()))), hold.clone());
        let now = Instant::now();
        assert_eq!(r.check(now), Some(Change::Paused));
        assert!(r.held_at_host());
        r.receive(InputEvent::Text("no".into()), now);
        assert!(events.lock().unwrap().is_empty());
        assert!(hold.resume());
        assert_eq!(r.check(now), Some(Change::Resumed));
        r.receive(InputEvent::Text("yes".into()), now);
        assert_eq!(events.lock().unwrap().len(), 1);
        hold.lower_to_view();
        assert!(!hold.resume());
        assert_eq!(r.check(now), Some(Change::Paused));
        assert_eq!(r.availability(), InputAvailability::MonitorUnavailable);
    }

    #[test]
    fn text_and_return_ids_only_rise_and_finish_refuses_later_input() {
        let events = Arc::new(Mutex::new(Vec::new()));
        let r = receiver(events.clone(), Arc::new(Idle(Mutex::new(quiet()))), InputHold::new(HoldMode::Remote));
        let now = Instant::now();
        assert_eq!(r.receive(InputEvent::TextAndReturn { id: 2, text: "a".into() }, now), Some((2, 0)));
        assert_eq!(r.receive(InputEvent::TextAndReturn { id: 2, text: "a".into() }, now), Some((2, 2)));
        assert_eq!(events.lock().unwrap().len(), 3);
        r.finish();
        r.receive(InputEvent::Text("late".into()), now);
        assert_eq!(events.lock().unwrap().len(), 3);
    }

    fn channels() -> (SecureChannel, SecureChannel) {
        let (a, b) = ([1u8; 32], [2u8; 32]);
        (SecureChannel::new(Role::Mac, &a, &b, 6), SecureChannel::new(Role::Device, &b, &a, 6))
    }

    #[test]
    fn a_session_opens_with_its_limits_streams_video_takes_input_and_says_why_it_ended() {
        let (host_link, viewer_link) = Pipe::pair();
        let (host_channel, mut viewer) = channels();
        let events = Arc::new(Mutex::new(Vec::new()));
        let plan = Plan::decide(&admission(DeviceKind::Desktop, true, true), true, true);
        let input = receiver(events.clone(), Arc::new(Idle(Mutex::new(quiet()))), InputHold::new(HoldMode::Remote));
        let session = Session::new(host_link, host_channel, plan, Some(input));
        let handle = session.handle();
        let asked = Arc::new(AtomicBool::new(false));
        let screen = FakeScreen { frames: 3, keyframe_asked: asked.clone() };
        let runner = thread::spawn(move || session.run(Box::new(screen)));

        let mut controls = Vec::new();
        let mut videos = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(5);
        while videos.len() < 3 && Instant::now() < deadline {
            if let Some(r) = viewer_link.receive(Duration::from_millis(100)).unwrap() {
                let (t, p) = viewer.open(&r).unwrap();
                match t {
                    RecordType::Control => controls.push(ControlMessage::decode(&p).unwrap()),
                    RecordType::Video => videos.push(VideoFrame::decode(&p).unwrap()),
                    _ => panic!("unexpected {t:?}"),
                }
            }
        }
        assert_eq!(controls[0], ControlMessage::SessionLimits { grant: SessionGrant::Control, idle: 3600, maximum: 28_800 });
        assert_eq!(controls[1], ControlMessage::InputAvailability(InputAvailability::Ready));
        assert_eq!(controls[2], ControlMessage::PointerPosition { x: 100, y: 200 });
        assert_eq!(controls[3], ControlMessage::Displays { count: 2, current: 0 });
        assert!(videos[0].is_keyframe && videos[0].parameter_sets.len() == 2);

        viewer_link.send(&viewer.seal(RecordType::Control, &ControlMessage::RequestKeyframe.encoded()).unwrap()).unwrap();
        viewer_link.send(&viewer.seal(RecordType::Input, &InputEvent::Key { code: 0x00, down: true, modifiers: 0 }.encode()).unwrap()).unwrap();
        let wait = Instant::now() + Duration::from_secs(2);
        while events.lock().unwrap().is_empty() && Instant::now() < wait {
            thread::sleep(Duration::from_millis(20));
        }
        handle.end(SessionEndReason::TurnedOff);
        let outcome = runner.join().unwrap();
        assert_eq!(outcome, Outcome::Ended(SessionEndReason::TurnedOff));
        assert!(asked.load(Ordering::SeqCst));
        let seen = events.lock().unwrap().clone();
        assert_eq!(seen, [InputEvent::Key { code: 0, down: true, modifiers: 0 }, InputEvent::Key { code: 0, down: false, modifiers: 0 }], "released at the end");
        let mut close = None;
        while let Ok(Some(r)) = viewer_link.receive(Duration::from_millis(50)) {
            let (t, p) = viewer.open(&r).unwrap();
            if t == RecordType::Close {
                close = Some(p);
            }
        }
        assert_eq!(close, Some(vec![SessionEndReason::TurnedOff as u8]));
    }

    #[test]
    fn a_view_only_session_drops_input_and_a_mac_message_from_the_viewer_ends_it() {
        let (host_link, viewer_link) = Pipe::pair();
        let (host_channel, mut viewer) = channels();
        let events = Arc::new(Mutex::new(Vec::new()));
        let plan = Plan::decide(&admission(DeviceKind::Desktop, true, false), true, true);
        let input = receiver(events.clone(), Arc::new(Idle(Mutex::new(quiet()))), InputHold::new(HoldMode::Remote));
        let session = Session::new(host_link, host_channel, plan, Some(input));
        let runner = thread::spawn(move || session.run(Box::new(FakeScreen { frames: 0, keyframe_asked: Arc::new(AtomicBool::new(false)) })));
        let first = viewer_link.receive(Duration::from_secs(2)).unwrap().unwrap();
        let (_, p) = viewer.open(&first).unwrap();
        assert_eq!(ControlMessage::decode(&p).unwrap(), ControlMessage::SessionLimits { grant: SessionGrant::Control, idle: 3600, maximum: 3600 });
        let second = viewer_link.receive(Duration::from_secs(2)).unwrap().unwrap();
        assert_eq!(ControlMessage::decode(&viewer.open(&second).unwrap().1).unwrap(), ControlMessage::InputAvailability(InputAvailability::ControlNotInThisBuild));
        viewer_link.send(&viewer.seal(RecordType::Input, &InputEvent::Text("x".into()).encode()).unwrap()).unwrap();
        viewer_link.send(&viewer.seal(RecordType::Control, &ControlMessage::MacLocked.encoded()).unwrap()).unwrap();
        assert_eq!(runner.join().unwrap(), Outcome::Failed);
        assert!(events.lock().unwrap().is_empty());
    }
}
