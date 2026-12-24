//! One Windows Viewer session to a community Mac (`ViewerSession`, `CommunityScreenConnector`, `InputForwarder`).
//!
//! authorization → directory → relay ticket → relay stream → protocol 6 handshake → Video records in, Input records out
//! only while the handshake admitted control under desktop trust. The credentials are renewed while the session runs;
//! a definite refusal, a changed member or a missing Mac ends it. Every record waits for the relay's forwarded ACK
//! (net.rs, 5 s). Nothing here reconnects: once a session ends, a person starts a new one with 「화면 보기」.
//! The private keys stay behind `Services` (the TPM on Windows); this module only sees signatures.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::access::{desktop_trust, viewer, AccessError, AccessRequest, Authority, Authorization, DeviceKind, Reply, Signer};
use crate::channel::{RecordType, SecureChannel};
use crate::client::ClientHandshake;
use crate::net::{Ending, RelayConnection, RelayStream};
use crate::relay::MAXIMUM_FRAME;
use crate::screen::{ControlMessage, InputAvailability, InputEvent, KeyboardAction, KeyboardState, MouseButton, SessionEndReason, SessionGrant, Sender, VideoFrame};
use crate::{handshake, COMMUNITY_VERSION};

/// One relay stream as the session uses it.
pub trait Link: Send + Sync {
    fn channel_id(&self) -> String;
    fn own_connection(&self) -> String;
    fn peer_connection(&self) -> Option<String>;
    fn set_max_frame(&self, value: usize);
    /// Returns once the relay forwarded the frame (or after its 5 s ACK timeout, as an error).
    fn send(&self, frame: &[u8]) -> Result<(), Ending>;
    fn receive(&self, timeout: Duration) -> Result<Option<Vec<u8>>, Ending>;
    fn cancel(&self);
}

/// A stream with the relay socket that carries it. Fields drop in order, so the stream goes first.
pub struct Dialed {
    pub stream: RelayStream,
    pub connection: RelayConnection,
}

impl Link for Dialed {
    fn channel_id(&self) -> String {
        self.stream.channel.clone()
    }
    fn own_connection(&self) -> String {
        self.stream.own_connection.clone()
    }
    fn peer_connection(&self) -> Option<String> {
        self.stream.peer_connection()
    }
    fn set_max_frame(&self, value: usize) {
        self.stream.set_max_frame(value)
    }
    fn send(&self, frame: &[u8]) -> Result<(), Ending> {
        self.stream.send(frame)
    }
    fn receive(&self, timeout: Duration) -> Result<Option<Vec<u8>>, Ending> {
        self.stream.receive(timeout)
    }
    fn cancel(&self) {
        self.stream.cancel();
        self.connection.close();
    }
}

/// The signing and network side of a session.
pub trait Services: Send + Sync + 'static {
    fn authority(&self) -> &Authority;
    /// Signs `request` with the operation key and returns the issuer's reply for exactly it.
    fn exchange(&self, request: &AccessRequest) -> Result<Reply, AccessError>;
    /// A relay stream to `peer`. `own` is kept current by the session, for the relay's ticket renewals.
    fn dial(&self, own: Arc<Mutex<Authorization>>, peer: &str) -> Result<Box<dyn Link>, AccessError>;
    /// The operation key, for the handshake's finish.
    fn signer(&self) -> &dyn Signer;
    fn now_ms(&self) -> u64 {
        crate::net::now_ms()
    }
}

/// A signer shared between the session's threads (a TPM key is `Send` but not `Sync`).
pub struct SharedSigner<S>(pub Arc<Mutex<S>>);
impl<S> Clone for SharedSigner<S> {
    fn clone(&self) -> Self {
        SharedSigner(self.0.clone())
    }
}
impl<S: Signer> Signer for SharedSigner<S> {
    fn public_key(&self) -> [u8; 65] {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).public_key()
    }
    fn sign(&self, message: &[u8]) -> Result<[u8; 64], AccessError> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).sign(message)
    }
}

/// The real services: the community Worker over HTTPS and its relay over WSS.
pub struct Network<S: Signer + Send + 'static> {
    pub authority: Authority,
    pub signer: SharedSigner<S>,
}

impl<S: Signer + Send + 'static> Services for Network<S> {
    fn authority(&self) -> &Authority {
        &self.authority
    }
    fn exchange(&self, request: &AccessRequest) -> Result<Reply, AccessError> {
        crate::net::exchange(&self.authority, request, &self.signer)
    }
    fn dial(&self, own: Arc<Mutex<Authorization>>, peer: &str) -> Result<Box<dyn Link>, AccessError> {
        let (authority, signer, current) = (self.authority.clone(), self.signer.clone(), own.clone());
        let tickets: crate::net::TicketProvider = Box::new(move |connection: &str| {
            let own = current.lock().unwrap_or_else(|e| e.into_inner()).clone();
            let request = viewer::screen_ticket(&own.enrollment_id, &own.community_id, connection, crate::net::now_ms())?;
            crate::net::exchange(&authority, &request, &signer)?.screen_client_ticket(&own, connection, crate::net::now_ms())
        });
        let snapshot = own.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let connection = RelayConnection::open(&self.authority, &snapshot, tickets, &self.signer)?;
        let stream = connection.open_channel(peer)?;
        Ok(Box::new(Dialed { stream, connection }))
    }
    fn signer(&self) -> &dyn Signer {
        &self.signer
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Timings {
    pub handshake: Duration,
    pub first_frame: Duration,
    pub renew: Duration,
    pub fence: Duration,
    pub tick: Duration,
}

impl Default for Timings {
    fn default() -> Self {
        Timings {
            handshake: Duration::from_secs(10),
            first_frame: Duration::from_secs(20),
            renew: Duration::from_secs(30),
            fence: Duration::from_secs(3),
            tick: Duration::from_millis(250),
        }
    }
}

/// The Mac's outbound queue bound; a Viewer that cannot keep up ends instead of growing.
const QUEUE: usize = 512;
/// Key events held behind one keyboard action (`InputForwarder` fence).
const FENCE_EVENTS: usize = 64;

/// Why a session ended. Every ending is final.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Ended {
    ByViewer,
    WindowClosed,
    Locked,
    Asleep,
    UserSwitched,
    Host(Option<SessionEndReason>),
    Link(Ending),
    Refused(String),
    Unavailable,
    NotMember,
    TargetMissing,
    Expired,
    Handshake,
    FirstFrame,
    Protocol,
    QueueFull,
}

impl Ended {
    pub fn code(&self) -> String {
        match self {
            Ended::ByViewer => "viewer".into(),
            Ended::WindowClosed => "window-closed".into(),
            Ended::Locked => "locked".into(),
            Ended::Asleep => "asleep".into(),
            Ended::UserSwitched => "user-switched".into(),
            Ended::Host(_) => "host".into(),
            Ended::Link(_) => "link".into(),
            Ended::Refused(code) => format!("refused:{code}"),
            Ended::Unavailable => "unavailable".into(),
            Ended::NotMember => "not-member".into(),
            Ended::TargetMissing => "target-missing".into(),
            Ended::Expired => "expired".into(),
            Ended::Handshake => "handshake".into(),
            Ended::FirstFrame => "first-frame".into(),
            Ended::Protocol => "protocol".into(),
            Ended::QueueFull => "queue-full".into(),
        }
    }

    /// What the window says (ScreenTargetText.ended wording).
    pub fn message(&self) -> String {
        use SessionEndReason as R;
        match self {
            Ended::ByViewer => "화면 보기를 끝냈습니다.".into(),
            Ended::WindowClosed => "창을 닫아 화면 보기를 끝냈습니다.".into(),
            Ended::Locked => "이 PC가 잠겨 화면 보기를 끝냈습니다.".into(),
            Ended::Asleep => "이 PC가 절전 상태에 들어가 화면 보기를 끝냈습니다.".into(),
            Ended::UserSwitched => "Windows 사용자가 바뀌어 화면 보기를 끝냈습니다.".into(),
            Ended::Host(reason) => match reason {
                Some(R::Idle) => "오래 조작이 없어 Mac이 화면 보기를 끝냈습니다.",
                Some(R::TimeLimit) => "허용 시간이 지나 Mac이 화면 보기를 끝냈습니다.",
                Some(R::EndedAtMac) => "Mac에서 화면 보기를 끝냈습니다.",
                Some(R::TurnedOff) => "Mac에서 화면 받기를 껐습니다.",
                Some(R::Revoked) => "이 PC의 화면 보기 권한이 해제되었습니다.",
                Some(R::Replaced) => "새 연결이 이 화면 보기를 대신했습니다.",
                Some(R::TurnedOffFromDevice) => "이 PC에서 Mac의 화면 받기를 껐습니다.",
                Some(R::TakenOver) => "다른 기기가 이 Mac 화면을 이어받았습니다.",
                Some(R::Busy) => "Mac이 다른 기기에 화면을 보여 주고 있습니다.",
                Some(R::CaptureUnavailable) => "Mac이 화면을 캡처할 수 없습니다. Mac의 화면 기록 권한을 확인하세요.",
                None => "Mac이 화면 보기를 끝냈습니다.",
            }
            .into(),
            Ended::Link(Ending::Unacknowledged) => "Mac에 전달되지 않아 연결을 끝냈습니다.".into(),
            Ended::Link(Ending::PeerUnreachable) => "Mac에 연결할 수 없습니다. Mac이 켜져 있고 화면 받기가 켜져 있는지 확인하세요.".into(),
            Ended::Link(_) => "연결이 끊겼습니다. 다시 보려면 「화면 보기」를 누르세요.".into(),
            Ended::Refused(code) => format!("커뮤니티가 요청을 거절했습니다 ({code})."),
            Ended::Unavailable => "커뮤니티 서버에 연결할 수 없습니다. 인터넷 연결을 확인하세요.".into(),
            Ended::NotMember => "이 PC의 등록 정보가 맞지 않습니다. 화면 보기 등록 상태를 확인하세요.".into(),
            Ended::TargetMissing => "이 Mac이 커뮤니티에 없거나 지금 화면을 받을 수 없습니다.".into(),
            Ended::Expired => "권한을 제때 갱신하지 못해 화면 보기를 끝냈습니다.".into(),
            Ended::Handshake => "Mac과 안전한 연결을 맺지 못했습니다. Mac에서 화면 받기가 켜져 있는지 확인하세요.".into(),
            Ended::FirstFrame => "Mac 화면이 20초 안에 오지 않아 끝냈습니다.".into(),
            Ended::Protocol => "Mac이 알 수 없는 메시지를 보내 연결을 끝냈습니다.".into(),
            Ended::QueueFull => "보낼 입력이 너무 많이 쌓여 연결을 끝냈습니다.".into(),
        }
    }

    /// Whether the Mac should be told goodbye (it ended nothing itself and the stream may still carry it).
    fn says_goodbye(&self) -> bool {
        !matches!(self, Ended::Host(_) | Ended::Link(_) | Ended::Protocol | Ended::QueueFull)
    }
}

/// What the window shows besides the picture.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ViewState {
    pub connected: bool,
    pub receiver_name: String,
    /// Admitted for control and still under desktop trust.
    pub can_control: bool,
    pub paused: bool,
    pub held_at_mac: bool,
    pub mac_locked: bool,
    pub availability: Option<InputAvailability>,
    pub grant: Option<SessionGrant>,
    pub displays: Option<(u8, u8)>,
    pub keyboard: Option<KeyboardState>,
}

impl ViewState {
    /// `canSendInput`: not paused, not held at the Mac, ready, and not a view-only grant.
    pub fn sends_input(&self) -> bool {
        self.connected
            && self.can_control
            && !self.paused
            && !self.held_at_mac
            && self.availability.is_none_or(|a| a == InputAvailability::Ready)
            && self.grant != Some(SessionGrant::View)
    }

    pub fn to_value(&self) -> Value {
        let availability = self.availability.map(|a| match a {
            InputAvailability::Ready => "ready",
            InputAvailability::PermissionsRequired => "permissions-required",
            InputAvailability::SecureInput => "secure-input",
            InputAvailability::MonitorUnavailable => "monitor-unavailable",
            InputAvailability::LocalActivity => "local-activity",
            InputAvailability::ViewOnly => "view-only",
            InputAvailability::NotificationsUnconfirmed => "notifications-unconfirmed",
            InputAvailability::ControlNotInThisBuild => "control-not-in-this-build",
        });
        let keyboard = self.keyboard.map(|k| {
            json!({"language": match k.language { crate::screen::InputLanguage::Korean => "korean", crate::screen::InputLanguage::Latin => "latin", _ => "other" },
                   "capsLock": k.caps_lock})
        });
        json!({
            "connected": self.connected,
            "receiverName": self.receiver_name,
            "canControl": self.can_control,
            "sendsInput": self.sends_input(),
            "paused": self.paused,
            "heldAtMac": self.held_at_mac,
            "macLocked": self.mac_locked,
            "availability": availability,
            "grant": self.grant.map(|g| if g == SessionGrant::View { "view" } else { "control" }),
            "displays": self.displays.map(|(count, current)| json!({"count": count, "current": current})),
            "keyboard": keyboard,
        })
    }
}

pub enum Event {
    State(ViewState),
    Video(VideoFrame),
    Ended(Ended),
}

/// What the window may ask the Mac for. Nothing here turns the Mac off or leaves the community.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ViewerControl {
    Keyframe,
    NextDisplay,
    SelectDisplay(u8),
    Keyboard(KeyboardAction),
}

enum Outbound {
    Record(RecordType, Vec<u8>),
    /// Stop after everything before it was sent.
    Finish,
}

/// Buttons and keys this Viewer holds down at the Mac (`HeldInputTracker`).
#[derive(Default)]
struct Held {
    buttons: Vec<MouseButton>,
    keys: Vec<u16>,
}

impl Held {
    fn note(&mut self, event: &InputEvent) {
        match *event {
            InputEvent::Button { button, down } => {
                self.buttons.retain(|b| *b != button);
                if down {
                    self.buttons.push(button);
                }
            }
            InputEvent::Key { code, down, .. } => {
                self.keys.retain(|k| *k != code);
                if down {
                    self.keys.push(code);
                }
            }
            _ => {}
        }
    }
    /// Buttons first, then keys.
    fn releases(&mut self) -> Vec<InputEvent> {
        let mut out: Vec<InputEvent> = self.buttons.drain(..).map(|button| InputEvent::Button { button, down: false }).collect();
        out.extend(self.keys.drain(..).map(|code| InputEvent::Key { code, down: false, modifiers: 0 }));
        out
    }
}

#[derive(Default)]
struct Live {
    view: ViewState,
    admitted_control: bool,
    link: Option<Arc<dyn Link>>,
    channel: Option<Arc<Mutex<SecureChannel>>>,
    outbound: Option<mpsc::SyncSender<Outbound>>,
    held: Held,
    fence: Option<(u32, Instant, Vec<InputEvent>)>,
    next_action: u32,
    own: Option<Arc<Mutex<Authorization>>>,
    target: Option<Authorization>,
    first_frame_by: Option<Instant>,
    have_keyframe: bool,
    asked_keyframe: bool,
}

struct Inner {
    services: Arc<dyn Services>,
    sink: Box<dyn Fn(Event) + Send + Sync>,
    timings: Timings,
    enrollment_id: String,
    community_id: String,
    target_device: String,
    ended: AtomicBool,
    live: Mutex<Live>,
}

/// A running session. Dropping the handle does not end it; `end` does (the window close calls it).
#[derive(Clone)]
pub struct Session {
    inner: Arc<Inner>,
}

impl Session {
    /// Starts connecting in the background. Called only from a person's 「화면 보기」 click.
    pub fn start(
        services: Arc<dyn Services>,
        enrollment_id: &str,
        community_id: &str,
        target_device: &str,
        timings: Timings,
        sink: Box<dyn Fn(Event) + Send + Sync>,
    ) -> Session {
        let inner = Arc::new(Inner {
            services,
            sink,
            timings,
            enrollment_id: enrollment_id.into(),
            community_id: community_id.into(),
            target_device: target_device.into(),
            ended: AtomicBool::new(false),
            live: Mutex::new(Live::default()),
        });
        let worker = inner.clone();
        let spawned = thread::Builder::new().name("agentstoz-viewer-connect".into()).spawn(move || {
            if let Err(why) = worker.connect() {
                worker.end(why);
            }
        });
        if spawned.is_err() {
            inner.end(Ended::Protocol);
        }
        Session { inner }
    }

    pub fn is_ended(&self) -> bool {
        self.inner.ended.load(Ordering::SeqCst)
    }

    pub fn state(&self) -> ViewState {
        self.inner.lock().view.clone()
    }

    /// Sends input when the session may control the Mac; returns whether it was taken.
    pub fn input(&self, events: Vec<InputEvent>) -> bool {
        self.inner.input(events)
    }

    pub fn control(&self, control: ViewerControl) -> bool {
        self.inner.control(control)
    }

    /// Lifts every held button and key (focus loss).
    pub fn release_held(&self) {
        let mut live = self.inner.lock();
        if let Err(why) = self.inner.release(&mut live) {
            drop(live);
            self.inner.end(why);
        }
    }

    pub fn end(&self, why: Ended) {
        self.inner.end(why);
    }
}

fn spawn(name: &str, f: impl FnOnce() + Send + 'static) -> Result<(), Ended> {
    thread::Builder::new().name(name.into()).spawn(f).map(|_| ()).map_err(|_| Ended::Protocol)
}

fn refused(error: AccessError) -> Ended {
    match error {
        AccessError::Service(code) if code == "UNAVAILABLE" => Ended::Unavailable,
        AccessError::Service(code) => Ended::Refused(code),
        AccessError::Signer(_) => Ended::Refused("SIGNER".into()),
        _ => Ended::Unavailable,
    }
}

/// The same member: only the lease times and the signed envelope may change.
fn same_member(old: &Authorization, new: &Authorization) -> bool {
    let mut aligned = new.clone();
    aligned.issued_at = old.issued_at;
    aligned.expires_at = old.expires_at;
    aligned.envelope = old.envelope.clone();
    aligned == *old
}

impl Inner {
    fn lock(&self) -> MutexGuard<'_, Live> {
        self.live.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn emit(&self, event: Event) {
        if !self.ended.load(Ordering::SeqCst) {
            (self.sink)(event);
        }
    }

    fn own(&self) -> Result<Authorization, Ended> {
        let now = self.services.now_ms();
        let request = viewer::authorization(&self.enrollment_id, &self.community_id, now).map_err(|_| Ended::Protocol)?;
        let reply = self.services.exchange(&request).map_err(refused)?;
        let own = reply.authorization(self.services.authority(), self.services.now_ms()).map_err(|_| Ended::NotMember)?;
        let key = crate::value::b64(&self.services.signer().public_key());
        if own.enrollment_id != self.enrollment_id || own.community_id != self.community_id || own.device_kind != DeviceKind::Desktop || own.public_key != key || !own.has("screen.view") {
            return Err(Ended::NotMember);
        }
        Ok(own)
    }

    fn target(&self, own: &Authorization) -> Result<Authorization, Ended> {
        let request = viewer::directory(&self.enrollment_id, &self.community_id, self.services.now_ms()).map_err(|_| Ended::Protocol)?;
        let reply = self.services.exchange(&request).map_err(refused)?;
        let members = reply.directory(self.services.authority(), &self.community_id, self.services.now_ms()).map_err(|_| Ended::Unavailable)?;
        members
            .into_iter()
            .find(|m| m.device_id == self.target_device && m.enrollment_id != own.enrollment_id && m.device_kind == DeviceKind::Desktop && m.has("screen.receive.view"))
            .ok_or(Ended::TargetMissing)
    }

    fn stopped(&self) -> Result<(), Ended> {
        if self.ended.load(Ordering::SeqCst) {
            Err(Ended::ByViewer)
        } else {
            Ok(())
        }
    }

    fn connect(self: &Arc<Self>) -> Result<(), Ended> {
        let own = self.own()?;
        let target = self.target(&own)?;
        self.stopped()?;
        let shared_own = Arc::new(Mutex::new(own.clone()));
        let link: Arc<dyn Link> = Arc::from(self.services.dial(shared_own.clone(), &target.device_id).map_err(|e| match e {
            AccessError::Service(code) if code != "UNAVAILABLE" => Ended::Refused(code),
            _ => Ended::Link(Ending::PeerUnreachable),
        })?);
        {
            let mut live = self.lock();
            live.link = Some(link.clone());
            live.own = Some(shared_own.clone());
        }
        if self.ended.load(Ordering::SeqCst) {
            link.cancel(); // ended while dialing
            return Ok(());
        }

        link.set_max_frame(handshake::MAX_FRAME);
        let requested_control = own.has("screen.control");
        let authority = self.services.authority();
        let client = ClientHandshake::new(authority, &own, &target, self.services.signer(), &link.channel_id(), &link.own_connection(), requested_control, self.services.now_ms())
            .map_err(|_| Ended::Handshake)?;
        link.send(&client.hello).map_err(Ended::Link)?;
        let deadline = Instant::now() + self.timings.handshake;
        let answer = loop {
            self.stopped()?;
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(Ended::Handshake);
            }
            match link.receive(left.min(self.timings.tick)) {
                Ok(Some(answer)) => break answer,
                Ok(None) => {}
                Err(Ending::PeerClosed | Ending::PeerUnreachable) => return Err(Ended::Handshake),
                Err(e) => return Err(Ended::Link(e)),
            }
        };
        let peer = link.peer_connection().ok_or(Ended::Handshake)?;
        let (finish, channel, admission) = client.finish(&answer, &peer, authority, self.services.signer(), self.services.now_ms()).map_err(|_| Ended::Handshake)?;
        link.send(&finish).map_err(Ended::Link)?;
        link.set_max_frame(MAXIMUM_FRAME);

        let (tx, rx) = mpsc::sync_channel::<Outbound>(QUEUE);
        let channel = Arc::new(Mutex::new(channel));
        let view = {
            let mut live = self.lock();
            if self.ended.load(Ordering::SeqCst) {
                return Ok(());
            }
            live.channel = Some(channel.clone());
            live.outbound = Some(tx);
            live.target = Some(admission.receiver.clone());
            live.admitted_control = admission.can_control;
            live.first_frame_by = Some(Instant::now() + self.timings.first_frame);
            live.view = ViewState { connected: true, receiver_name: admission.receiver.name.clone(), can_control: admission.can_control, ..Default::default() };
            live.view.clone()
        };
        self.emit(Event::State(view));

        let (sender, receiver, watchdog, renewer) = (self.clone(), self.clone(), self.clone(), self.clone());
        let (send_link, send_channel) = (link.clone(), channel.clone());
        spawn("agentstoz-viewer-send", move || sender.send_loop(rx, send_link, send_channel))?;
        spawn("agentstoz-viewer-receive", move || receiver.receive_loop(link, channel))?;
        spawn("agentstoz-viewer-watch", move || watchdog.watch_loop())?;
        spawn("agentstoz-viewer-renew", move || renewer.renew_loop(shared_own))?;
        Ok(())
    }

    fn send_loop(self: Arc<Self>, rx: mpsc::Receiver<Outbound>, link: Arc<dyn Link>, channel: Arc<Mutex<SecureChannel>>) {
        while let Ok(item) = rx.recv() {
            let (kind, payload) = match item {
                Outbound::Record(kind, payload) => (kind, payload),
                Outbound::Finish => break,
            };
            let sealed = channel.lock().unwrap_or_else(|e| e.into_inner()).seal(kind, &payload);
            let result = match sealed {
                Ok(record) => link.send(&record).map_err(Ended::Link),
                Err(_) => Err(Ended::Protocol),
            };
            if let Err(why) = result {
                self.end(why);
                break;
            }
        }
        link.cancel();
    }

    fn receive_loop(self: Arc<Self>, link: Arc<dyn Link>, channel: Arc<Mutex<SecureChannel>>) {
        loop {
            if self.ended.load(Ordering::SeqCst) {
                return;
            }
            let record = match link.receive(self.timings.tick) {
                Ok(Some(record)) => record,
                Ok(None) => continue,
                Err(e) => return self.end(Ended::Link(e)),
            };
            let opened = channel.lock().unwrap_or_else(|e| e.into_inner()).open(&record);
            let result = match opened {
                Ok((RecordType::Video, payload)) => self.video(&payload),
                Ok((RecordType::Control, payload)) => self.mac_control(&payload),
                Ok((RecordType::Close, payload)) => Err(Ended::Host(SessionEndReason::from_close(&payload, COMMUNITY_VERSION))),
                _ => Err(Ended::Protocol),
            };
            if let Err(why) = result {
                return self.end(why);
            }
        }
    }

    fn video(&self, payload: &[u8]) -> Result<(), Ended> {
        let frame = VideoFrame::decode(payload).map_err(|_| Ended::Protocol)?;
        let mut live = self.lock();
        if !frame.is_keyframe && !live.have_keyframe {
            // A delta before any keyframe cannot be decoded: ask once (`ViewerSession`).
            if !live.asked_keyframe {
                live.asked_keyframe = true;
                Self::queue(&mut live, Outbound::Record(RecordType::Control, ControlMessage::RequestKeyframe.encode()))?;
            }
            return Ok(());
        }
        live.have_keyframe |= frame.is_keyframe;
        live.first_frame_by = None;
        drop(live);
        self.emit(Event::Video(frame));
        Ok(())
    }

    fn mac_control(&self, payload: &[u8]) -> Result<(), Ended> {
        let message = ControlMessage::decode(payload, COMMUNITY_VERSION).map_err(|_| Ended::Protocol)?;
        if message.sender() != Sender::Mac {
            return Err(Ended::Protocol);
        }
        let mut live = self.lock();
        let before = live.view.clone();
        let mut flush = false;
        match message {
            ControlMessage::RemoteInputPaused => live.view.paused = true,
            ControlMessage::RemoteInputResumed => live.view.paused = false,
            ControlMessage::MacLocked => live.view.mac_locked = true,
            ControlMessage::MacUnlocked => live.view.mac_locked = false,
            ControlMessage::Displays { count, current } => live.view.displays = Some((count, current)),
            ControlMessage::KeyboardState { id, state, .. } => {
                live.view.keyboard = Some(state);
                flush = live.fence.as_ref().is_some_and(|f| f.0 == id);
            }
            ControlMessage::InputAvailability(a) => live.view.availability = Some(a),
            ControlMessage::SessionLimits { grant, .. } => live.view.grant = Some(grant),
            ControlMessage::InputHeldAtMac(held) => live.view.held_at_mac = held,
            _ => {}
        }
        if before.sends_input() && !live.view.sends_input() {
            live.fence = None;
            self.release(&mut live)?;
        }
        if flush {
            self.flush_fence(&mut live)?;
        }
        let view = live.view.clone();
        drop(live);
        if view != before {
            self.emit(Event::State(view));
        }
        Ok(())
    }

    fn watch_loop(self: Arc<Self>) {
        while !self.ended.load(Ordering::SeqCst) {
            thread::sleep(self.timings.tick);
            let now = self.services.now_ms();
            let mut live = self.lock();
            let own_expiry = live.own.as_ref().map(|o| o.lock().unwrap_or_else(|e| e.into_inner()).expires_at).unwrap_or(0);
            let target_expiry = live.target.as_ref().map(|t| t.expires_at).unwrap_or(0);
            let why = if now >= own_expiry.min(target_expiry) {
                Some(Ended::Expired)
            } else if live.first_frame_by.is_some_and(|by| Instant::now() >= by) {
                Some(Ended::FirstFrame)
            } else if live.fence.as_ref().is_some_and(|f| f.1 <= Instant::now()) {
                self.flush_fence(&mut live).err()
            } else {
                None
            };
            drop(live);
            if let Some(why) = why {
                return self.end(why);
            }
        }
    }

    /// Re-reads both credentials. A definite refusal or a changed member ends the session; an unknown outcome is
    /// retried until the watchdog ends it at the old credentials' expiry.
    fn renew_loop(self: Arc<Self>, shared_own: Arc<Mutex<Authorization>>) {
        let mut next = Instant::now() + self.timings.renew;
        while !self.ended.load(Ordering::SeqCst) {
            thread::sleep(self.timings.tick);
            if Instant::now() < next {
                continue;
            }
            next = Instant::now() + self.timings.renew;
            let (old_own, old_target) = {
                let live = self.lock();
                (shared_own.lock().unwrap_or_else(|e| e.into_inner()).clone(), live.target.clone())
            };
            let Some(old_target) = old_target else { continue };
            let renewed = self.own().and_then(|own| self.target(&own).map(|target| (own, target)));
            let (own, target) = match renewed {
                Ok(pair) => pair,
                Err(Ended::Unavailable) => continue,
                Err(why) => return self.end(why),
            };
            if !same_member(&old_own, &own) {
                return self.end(Ended::NotMember);
            }
            if !same_member(&old_target, &target) {
                return self.end(Ended::TargetMissing);
            }
            let trust = desktop_trust(&own, &target);
            *shared_own.lock().unwrap_or_else(|e| e.into_inner()) = own;
            let mut live = self.lock();
            live.target = Some(target);
            let before = live.view.clone();
            if !trust && live.view.can_control {
                if let Err(why) = self.release(&mut live) {
                    drop(live);
                    return self.end(why);
                }
                live.view.can_control = false;
                live.fence = None;
            }
            let view = live.view.clone();
            drop(live);
            if view != before {
                self.emit(Event::State(view));
            }
        }
    }

    fn queue(live: &mut Live, item: Outbound) -> Result<(), Ended> {
        let tx = live.outbound.as_ref().ok_or(Ended::ByViewer)?;
        match tx.try_send(item) {
            Ok(()) => Ok(()),
            Err(mpsc::TrySendError::Full(_)) => Err(Ended::QueueFull),
            Err(mpsc::TrySendError::Disconnected(_)) => Err(Ended::ByViewer),
        }
    }

    fn send_input(live: &mut Live, event: InputEvent) -> Result<(), Ended> {
        live.held.note(&event);
        Self::queue(live, Outbound::Record(RecordType::Input, event.encode()))
    }

    /// Lifts held input while the session may still deliver input at all.
    fn release(&self, live: &mut Live) -> Result<(), Ended> {
        let releases = live.held.releases();
        if !(live.view.connected && live.view.can_control) {
            return Ok(());
        }
        for event in releases {
            Self::queue(live, Outbound::Record(RecordType::Input, event.encode()))?;
        }
        Ok(())
    }

    fn flush_fence(&self, live: &mut Live) -> Result<(), Ended> {
        let Some((_, _, held)) = live.fence.take() else { return Ok(()) };
        if !live.view.sends_input() {
            return Ok(());
        }
        for event in held {
            Self::send_input(live, event)?;
        }
        Ok(())
    }

    fn input(&self, events: Vec<InputEvent>) -> bool {
        if self.ended.load(Ordering::SeqCst) {
            return false;
        }
        let mut live = self.lock();
        if !live.view.sends_input() {
            return false;
        }
        let mut result = Ok(true);
        for event in events {
            let keyboard = matches!(event, InputEvent::Key { .. } | InputEvent::Text(_) | InputEvent::TextAndReturn { .. });
            if let (true, Some(fence)) = (keyboard, live.fence.as_mut()) {
                if fence.2.len() >= FENCE_EVENTS {
                    result = Ok(false);
                    break;
                }
                fence.2.push(event);
                continue;
            }
            if let Err(why) = Self::send_input(&mut live, event) {
                result = Err(why);
                break;
            }
        }
        drop(live);
        match result {
            Ok(taken) => taken,
            Err(why) => {
                self.end(why);
                false
            }
        }
    }

    fn control(&self, control: ViewerControl) -> bool {
        if self.ended.load(Ordering::SeqCst) {
            return false;
        }
        let mut live = self.lock();
        if !live.view.connected {
            return false;
        }
        let message = match control {
            ViewerControl::Keyframe => ControlMessage::RequestKeyframe,
            ViewerControl::NextDisplay => ControlMessage::NextDisplay,
            ViewerControl::SelectDisplay(index) => ControlMessage::SelectDisplay(index),
            ViewerControl::Keyboard(action) => {
                if !live.view.sends_input() || live.fence.is_some() {
                    return false;
                }
                live.next_action = live.next_action.wrapping_add(1).max(1);
                let id = live.next_action;
                live.fence = Some((id, Instant::now() + self.timings.fence, Vec::new()));
                ControlMessage::KeyboardAction { id, action }
            }
        };
        let result = Self::queue(&mut live, Outbound::Record(RecordType::Control, message.encode()));
        drop(live);
        match result {
            Ok(()) => true,
            Err(why) => {
                self.end(why);
                false
            }
        }
    }

    /// Ends once. The Mac is told goodbye through the same ordered queue when it did not end the session itself.
    fn end(&self, why: Ended) {
        if self.ended.swap(true, Ordering::SeqCst) {
            return;
        }
        let mut live = self.lock();
        let mut queued = false;
        if why.says_goodbye() && live.outbound.is_some() {
            let _ = self.release(&mut live);
            queued = Self::queue(&mut live, Outbound::Record(RecordType::Close, Vec::new())).is_ok() && Self::queue(&mut live, Outbound::Finish).is_ok();
        }
        live.view.connected = false;
        live.outbound = None; // the sender drains what is queued, then cancels the stream
        live.fence = None;
        let link = live.link.take();
        let sender_running = live.channel.is_some();
        drop(live);
        if let Some(link) = link {
            if !queued || !sender_running {
                link.cancel();
            }
        }
        (self.sink)(Event::Ended(why));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::access::{Envelope, RESPONSE_DOMAIN};
    use crate::channel::Role;
    use crate::handshake::*;
    use crate::length_prefixed;
    use crate::screen::{SessionLimits, MouseButton};
    use crate::sha256;
    use crate::value::b64;
    use p256::ecdsa::signature::Signer as _;
    use p256::ecdsa::{Signature, SigningKey};
    use p256::SecretKey;
    use std::sync::atomic::AtomicUsize;

    struct Key(SigningKey);
    impl Key {
        fn seed(seed: &str) -> Self {
            Key(SigningKey::from_slice(&sha256(seed.as_bytes())).unwrap())
        }
        fn text(&self) -> String {
            b64(&self.public_key())
        }
    }
    impl Signer for Key {
        fn public_key(&self) -> [u8; 65] {
            self.0.verifying_key().to_encoded_point(false).as_bytes().try_into().unwrap()
        }
        fn sign(&self, m: &[u8]) -> Result<[u8; 64], AccessError> {
            let s: Signature = self.0.sign(m);
            Ok(s.to_bytes().into())
        }
    }

    const PROFILE: &str = "51c574e8-2109-4065-92e0-66523c206fe8";
    const COMMUNITY: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const WIN_ENROLLMENT: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const WIN_DEVICE: &str = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const MAC_ENROLLMENT: &str = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const MAC_DEVICE: &str = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const CHANNEL: &str = "30000000-0000-4000-8000-000000000006";
    const WIN_CONNECTION: &str = "40000000-0000-4000-8000-000000000001";
    const MAC_CONNECTION: &str = "40000000-0000-4000-8000-000000000007";
    const ORIGIN: &str = "https://agentstoz-screen-community.agentstoz-screen-community.workers.dev";

    fn credential(device: &str, enrollment: &str, name: &str, seed: &str, caps: &[&str], now: u64) -> Value {
        json!({"version":1,"communityId":COMMUNITY,"profileId":PROFILE,"enrollmentId":enrollment,"deviceId":device,"deviceKind":"desktop","name":name,
            "hostPublicKey":Key::seed(&format!("{seed} host")).text(),"publicKey":Key::seed(&format!("{seed} operation")).text(),
            "biometricPublicKey":Key::seed(&format!("{seed} owner")).text(),"controlKey":null,"agentDeviceId":null,"capabilities":caps,
            "revision":1,"keyEpoch":1,"issuedAt":now,"expiresAt":now+90_000})
    }

    struct Fixture {
        authority: Authority,
        operation: Key,
        mac_caps: Mutex<Vec<&'static str>>,
        mac_listed: AtomicBool,
        refusal: Mutex<Option<String>>,
        dials: AtomicUsize,
        mac_side: Mutex<Option<Pipe>>,
    }

    impl Fixture {
        fn new(mac_caps: &[&'static str]) -> Arc<Self> {
            Arc::new(Fixture {
                authority: Authority::new(ORIGIN, &Key::seed("issuer").text(), PROFILE).unwrap(),
                operation: Key::seed("win operation"),
                mac_caps: Mutex::new(mac_caps.to_vec()),
                mac_listed: AtomicBool::new(true),
                refusal: Mutex::new(None),
                dials: AtomicUsize::new(0),
                mac_side: Mutex::new(None),
            })
        }
        fn reply(&self, kind: &str, request_id: &str, mut payload: Value) -> Result<Reply, AccessError> {
            let at = crate::net::now_ms();
            // A credential is issued at its reply's own time.
            let stamp = |c: &mut Value| {
                c["issuedAt"] = json!(at);
                c["expiresAt"] = json!(at + 90_000);
            };
            match payload.as_array_mut() {
                Some(members) => members.iter_mut().for_each(stamp),
                None => stamp(&mut payload),
            }
            let bytes = serde_json::to_vec(&json!([2, kind, request_id, at, payload])).unwrap();
            let signature = Key::seed("issuer").sign(&[RESPONSE_DOMAIN, &bytes].concat()).unwrap();
            Reply::verify(&Envelope { payload: b64(&bytes), signature: b64(&signature) }, &self.authority, Some(request_id), at)
        }
        fn own(now: u64) -> Value {
            credential(WIN_DEVICE, WIN_ENROLLMENT, "2호", "win", &["screen.view", "screen.control", "screen.desktop-trust"], now)
        }
        fn mac(&self, now: u64) -> Value {
            credential(MAC_DEVICE, MAC_ENROLLMENT, "1호", "mac", &self.mac_caps.lock().unwrap(), now)
        }
        fn mac_authorization(&self) -> Authorization {
            self.reply("authorization", "ffffffff-ffff-4fff-8fff-ffffffffffff", self.mac(crate::net::now_ms())).unwrap().authorization(&self.authority, crate::net::now_ms()).unwrap()
        }
    }

    impl Services for Fixture {
        fn authority(&self) -> &Authority {
            &self.authority
        }
        fn exchange(&self, request: &AccessRequest) -> Result<Reply, AccessError> {
            if let Some(code) = self.refusal.lock().unwrap().clone() {
                return Err(AccessError::Service(code));
            }
            let fields: Value = serde_json::from_slice(&request.bytes).unwrap();
            assert_eq!(fields[5], WIN_ENROLLMENT, "signed as this enrollment");
            let now = crate::net::now_ms();
            match fields[1].as_str().unwrap() {
                "authorization" => self.reply("authorization", &request.id, Self::own(now)),
                "directory" => {
                    let mut members = vec![Self::own(now)];
                    if self.mac_listed.load(Ordering::SeqCst) {
                        members.push(self.mac(now));
                    }
                    self.reply("directory", &request.id, json!(members))
                }
                other => panic!("unexpected {other}"),
            }
        }
        fn dial(&self, own: Arc<Mutex<Authorization>>, peer: &str) -> Result<Box<dyn Link>, AccessError> {
            assert_eq!(peer, MAC_DEVICE);
            assert_eq!(own.lock().unwrap().device_id, WIN_DEVICE);
            self.dials.fetch_add(1, Ordering::SeqCst);
            let (win, mac) = Pipe::pair();
            *self.mac_side.lock().unwrap() = Some(mac);
            Ok(Box::new(win))
        }
        fn signer(&self) -> &dyn Signer {
            &self.operation
        }
    }

    /// An in-memory relay stream: frames in order, `cancel` closes the far end's receive.
    struct Pipe {
        tx: Mutex<Option<mpsc::Sender<Vec<u8>>>>,
        rx: Mutex<mpsc::Receiver<Vec<u8>>>,
        cancelled: AtomicBool,
        own: &'static str,
        peer: &'static str,
    }
    impl Pipe {
        fn pair() -> (Pipe, Pipe) {
            let (a_tx, a_rx) = mpsc::channel();
            let (b_tx, b_rx) = mpsc::channel();
            let pipe = |tx, rx, own, peer| Pipe { tx: Mutex::new(Some(tx)), rx: Mutex::new(rx), cancelled: AtomicBool::new(false), own, peer };
            (pipe(a_tx, b_rx, WIN_CONNECTION, MAC_CONNECTION), pipe(b_tx, a_rx, MAC_CONNECTION, WIN_CONNECTION))
        }
    }
    impl Link for Pipe {
        fn channel_id(&self) -> String {
            CHANNEL.into()
        }
        fn own_connection(&self) -> String {
            self.own.into()
        }
        fn peer_connection(&self) -> Option<String> {
            Some(self.peer.into())
        }
        fn set_max_frame(&self, _: usize) {}
        fn send(&self, frame: &[u8]) -> Result<(), Ending> {
            match self.tx.lock().unwrap().as_ref() {
                Some(tx) => tx.send(frame.to_vec()).map_err(|_| Ending::PeerClosed),
                None => Err(Ending::Local),
            }
        }
        fn receive(&self, timeout: Duration) -> Result<Option<Vec<u8>>, Ending> {
            if self.cancelled.load(Ordering::SeqCst) {
                return Err(Ending::Local);
            }
            match self.rx.lock().unwrap().recv_timeout(timeout) {
                Ok(frame) => Ok(Some(frame)),
                Err(mpsc::RecvTimeoutError::Timeout) => Ok(None),
                Err(mpsc::RecvTimeoutError::Disconnected) => Err(Ending::PeerClosed),
            }
        }
        fn cancel(&self) {
            self.cancelled.store(true, Ordering::SeqCst);
            self.tx.lock().unwrap().take();
        }
    }

    /// The Mac's end, as `CommunityScreenHostHandshake` and `ScreenHostSession` would answer.
    struct Mac {
        pipe: Pipe,
        channel: SecureChannel,
    }
    impl Mac {
        fn accept(fixture: &Fixture) -> Mac {
            let deadline = Instant::now() + Duration::from_secs(5);
            let pipe = loop {
                if let Some(pipe) = fixture.mac_side.lock().unwrap().take() {
                    break pipe;
                }
                assert!(Instant::now() < deadline, "the viewer never dialed");
                thread::sleep(Duration::from_millis(10));
            };
            let hello = pipe.receive(Duration::from_secs(5)).unwrap().unwrap();
            let fields = length_prefixed::decode(&hello, 9).unwrap();
            assert_eq!(fields[1], MAC_DEVICE.as_bytes());
            assert_eq!(fields[2], CHANNEL.as_bytes());
            assert_eq!(fields[3], WIN_CONNECTION.as_bytes());
            let receiver = fixture.mac_authorization();
            let ephemeral = SecretKey::from_slice(&sha256(b"viewer test host ephemeral")).unwrap();
            let header = length_prefixed::encode(&[
                ANSWER_TAG.as_bytes(),
                &receiver.envelope.to_json(),
                &[7u8; NONCE_SIZE],
                &x963(&ephemeral.public_key()),
                MAC_CONNECTION.as_bytes(),
                &sha256(&hello),
            ]);
            let hash = transcript_hash(&hello, &header);
            let labels = Labels::new(COMMUNITY_VERSION);
            let keys = SessionKeys::derive(&shared_secret(&ephemeral, &ephemeral_public_key(&fields[7]).unwrap()), &hash, &labels);
            let proof = Key::seed("mac host").sign(&[labels.mac_signature.as_slice(), &hash].concat()).unwrap();
            pipe.send(&length_prefixed::encode(&[header.as_slice(), &proof, &confirmation(&keys.mac_confirm, &hash, &proof)])).unwrap();
            let finish = pipe.receive(Duration::from_secs(5)).unwrap().unwrap();
            let finish = length_prefixed::decode(&finish, 3).unwrap();
            let operation = crate::value::key(&Key::seed("win operation").text()).unwrap();
            assert!(crate::access::verify(&operation, &[labels.device_signature.as_slice(), &hash].concat(), &finish[1]));
            assert!(confirmation_is_valid(&finish[2], &keys.device_confirm, &hash, &finish[1]));
            Mac { pipe, channel: SecureChannel::new(Role::Mac, &keys.mac_to_device, &keys.device_to_mac, COMMUNITY_VERSION) }
        }
        fn send(&mut self, kind: RecordType, payload: &[u8]) {
            let record = self.channel.seal(kind, payload).unwrap();
            self.pipe.send(&record).unwrap();
        }
        fn next(&mut self, timeout: Duration) -> Option<(RecordType, Vec<u8>)> {
            match self.pipe.receive(timeout) {
                Ok(Some(record)) => Some(self.channel.open(&record).unwrap()),
                _ => None,
            }
        }
    }

    const SPS: [u8; 4] = [0x67, 0x64, 0x00, 0x1F];
    const PPS: [u8; 4] = [0x68, 0xEE, 0x3C, 0x80];
    const NAL: [u8; 7] = [0, 0, 0, 3, 0x65, 0x88, 0x84];

    fn keyframe() -> Vec<u8> {
        VideoFrame::new(true, 1, vec![SPS.to_vec(), PPS.to_vec()], NAL.to_vec()).unwrap().encode()
    }
    fn delta() -> Vec<u8> {
        VideoFrame::new(false, 2, vec![], vec![0, 0, 0, 1, 0x41]).unwrap().encode()
    }

    const TRUSTED_MAC: &[&str] = &["screen.receive.view", "screen.receive.control", "screen.desktop-trust"];

    fn start(fixture: &Arc<Fixture>, timings: Timings) -> (Session, mpsc::Receiver<Event>) {
        let (tx, rx) = mpsc::channel();
        let tx = Mutex::new(tx);
        let session = Session::start(fixture.clone(), WIN_ENROLLMENT, COMMUNITY, MAC_DEVICE, timings, Box::new(move |e| {
            let _ = tx.lock().unwrap().send(e);
        }));
        (session, rx)
    }
    fn fast() -> Timings {
        Timings { tick: Duration::from_millis(20), ..Timings::default() }
    }
    fn next_state(rx: &mpsc::Receiver<Event>) -> ViewState {
        match rx.recv_timeout(Duration::from_secs(5)).unwrap() {
            Event::State(s) => s,
            Event::Ended(e) => panic!("ended: {e:?}"),
            Event::Video(_) => panic!("video before state"),
        }
    }
    fn ended(rx: &mpsc::Receiver<Event>) -> Ended {
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if let Ok(Event::Ended(e)) = rx.recv_timeout(Duration::from_millis(100)) {
                return e;
            }
        }
        panic!("the session did not end");
    }

    #[test]
    fn a_trusted_session_shows_video_sends_input_and_the_mac_ending_is_final() {
        let fixture = Fixture::new(TRUSTED_MAC);
        let (session, events) = start(&fixture, fast());
        let mut mac = Mac::accept(&fixture);
        let state = next_state(&events);
        assert!(state.connected && state.can_control && state.sends_input());
        assert_eq!(state.receiver_name, "1호");

        mac.send(RecordType::Video, &keyframe());
        match events.recv_timeout(Duration::from_secs(5)).unwrap() {
            Event::Video(frame) => assert!(frame.is_keyframe && frame.avc_configuration().is_some()),
            _ => panic!("expected video"),
        }
        let down = InputEvent::Key { code: 0x00, down: true, modifiers: 0 };
        assert!(session.input(vec![down.clone(), InputEvent::Button { button: MouseButton::Left, down: true }]));
        let (kind, payload) = mac.next(Duration::from_secs(5)).unwrap();
        assert_eq!((kind, InputEvent::decode(&payload, COMMUNITY_VERSION).unwrap()), (RecordType::Input, down));
        mac.next(Duration::from_secs(5)).unwrap();
        // Focus loss lifts the button first, then the key.
        session.release_held();
        let lifted: Vec<InputEvent> = (0..2).map(|_| InputEvent::decode(&mac.next(Duration::from_secs(5)).unwrap().1, COMMUNITY_VERSION).unwrap()).collect();
        assert_eq!(lifted, [InputEvent::Button { button: MouseButton::Left, down: false }, InputEvent::Key { code: 0x00, down: false, modifiers: 0 }]);

        // A view-only grant stops input.
        mac.send(RecordType::Control, &ControlMessage::SessionLimits { grant: SessionGrant::View, limits: SessionLimits { idle_seconds: 600, maximum_seconds: Some(3600) } }.encode());
        assert!(!next_state(&events).sends_input());
        assert!(!session.input(vec![InputEvent::PointerMove { x: 0.5, y: 0.5 }]));

        mac.send(RecordType::Close, &[SessionEndReason::EndedAtMac as u8]);
        assert_eq!(ended(&events), Ended::Host(Some(SessionEndReason::EndedAtMac)));
        assert!(session.is_ended() && !session.input(vec![InputEvent::PointerMove { x: 0.5, y: 0.5 }]));
        thread::sleep(Duration::from_millis(200));
        assert_eq!(fixture.dials.load(Ordering::SeqCst), 1, "nothing reconnects");
    }

    #[test]
    fn without_desktop_trust_the_viewer_only_views_and_says_goodbye_when_closed() {
        let fixture = Fixture::new(&["screen.receive.view", "screen.receive.control"]);
        let (session, events) = start(&fixture, fast());
        let mut mac = Mac::accept(&fixture);
        let state = next_state(&events);
        assert!(state.connected && !state.can_control);
        assert!(!session.input(vec![InputEvent::Key { code: 0x00, down: true, modifiers: 0 }]));
        assert!(!session.control(ViewerControl::Keyboard(KeyboardAction::Korean)));
        session.end(Ended::WindowClosed);
        assert_eq!(ended(&events), Ended::WindowClosed);
        assert_eq!(mac.next(Duration::from_secs(5)).unwrap(), (RecordType::Close, vec![]), "no input, only the goodbye");
    }

    #[test]
    fn a_delta_before_any_keyframe_asks_once_and_no_picture_ends_the_session() {
        let fixture = Fixture::new(TRUSTED_MAC);
        let (_session, events) = start(&fixture, Timings { first_frame: Duration::from_millis(600), ..fast() });
        let mut mac = Mac::accept(&fixture);
        next_state(&events);
        mac.send(RecordType::Video, &delta());
        mac.send(RecordType::Video, &delta());
        assert_eq!(mac.next(Duration::from_secs(5)).unwrap(), (RecordType::Control, ControlMessage::RequestKeyframe.encode()));
        assert_eq!(mac.next(Duration::from_millis(200)), None, "asked only once");
        assert_eq!(ended(&events), Ended::FirstFrame);
    }

    #[test]
    fn a_keyboard_action_fences_keys_until_the_mac_answers() {
        let fixture = Fixture::new(TRUSTED_MAC);
        let (session, events) = start(&fixture, fast());
        let mut mac = Mac::accept(&fixture);
        next_state(&events);
        assert!(session.control(ViewerControl::Keyboard(KeyboardAction::Korean)));
        let (kind, payload) = mac.next(Duration::from_secs(5)).unwrap();
        assert_eq!(kind, RecordType::Control);
        let ControlMessage::KeyboardAction { id, action } = ControlMessage::decode(&payload, COMMUNITY_VERSION).unwrap() else { panic!() };
        assert_eq!(action, KeyboardAction::Korean);
        let key = InputEvent::Key { code: 0x01, down: true, modifiers: 0 };
        assert!(session.input(vec![key.clone()]));
        assert_eq!(mac.next(Duration::from_millis(200)), None, "held behind the fence");
        let state = KeyboardState { language: crate::screen::InputLanguage::Korean, caps_lock: false, can_select_latin: true, can_select_korean: true };
        mac.send(RecordType::Control, &ControlMessage::KeyboardState { id, state, result: crate::screen::ControlResult::Applied }.encode());
        assert_eq!(mac.next(Duration::from_secs(5)).unwrap(), (RecordType::Input, key.encode()));
        session.end(Ended::ByViewer);
    }

    #[test]
    fn a_wrong_sender_a_refusal_or_a_missing_mac_ends_the_session() {
        // The Mac may not send a Viewer's control message.
        let fixture = Fixture::new(TRUSTED_MAC);
        let (_s, events) = start(&fixture, fast());
        let mut mac = Mac::accept(&fixture);
        next_state(&events);
        mac.send(RecordType::Control, &ControlMessage::RequestKeyframe.encode());
        assert_eq!(ended(&events), Ended::Protocol);

        // The renewal finds the Mac gone from the directory.
        let fixture = Fixture::new(TRUSTED_MAC);
        let (_s, events) = start(&fixture, Timings { renew: Duration::from_millis(100), ..fast() });
        let _mac = Mac::accept(&fixture);
        next_state(&events);
        fixture.mac_listed.store(false, Ordering::SeqCst);
        assert_eq!(ended(&events), Ended::TargetMissing);

        // The renewal gets a signed refusal.
        let fixture = Fixture::new(TRUSTED_MAC);
        let (_s, events) = start(&fixture, Timings { renew: Duration::from_millis(100), ..fast() });
        let _mac = Mac::accept(&fixture);
        next_state(&events);
        *fixture.refusal.lock().unwrap() = Some("NOT_AUTHORIZED".into());
        assert_eq!(ended(&events), Ended::Refused("NOT_AUTHORIZED".into()));

        // A Mac that does not receive screens is never dialed.
        let fixture = Fixture::new(TRUSTED_MAC);
        fixture.mac_listed.store(false, Ordering::SeqCst);
        let (_s, events) = start(&fixture, fast());
        assert_eq!(ended(&events), Ended::TargetMissing);
        assert_eq!(fixture.dials.load(Ordering::SeqCst), 0);
    }
}
