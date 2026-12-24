//! Network: the issuer's HTTPS access endpoint and the relay WSS (`CommunityAccessHTTP`,
//! `CommunityRelayMultiplexer` / `CommunityRelayHubConnection` in ScreenControlCore).
//!
//! One I/O thread owns the socket. A stream's `send` waits for the relay's `forwarded` admission of every
//! fragment (5 s) — admission only, never proof of receipt; protocol 6 proves that. Nothing here reconnects:
//! a closed socket or stream is final (DESIGN.md 「자동 재연결 없음」). Only the client role exists so far.

use std::collections::{HashMap, VecDeque};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tungstenite::client::IntoClientRequest;
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{Message, WebSocket};

use crate::access::{AccessError, AccessRequest, Authority, Authorization, Envelope, RelayTicket, Reply, Signer};
use crate::relay::*;
use crate::value::new_id;

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn unavailable<E>(_: E) -> AccessError {
    AccessError::Service("UNAVAILABLE".into())
}

/// `POST {origin}/v2` with a signed request; the reply must be issuer-signed for exactly this request.
pub fn exchange(authority: &Authority, request: &AccessRequest, signer: &dyn Signer) -> Result<Reply, AccessError> {
    post(authority, &request.signed(signer)?, &request.id)
}

/// `exchange` for a request signed beforehand, so a mutation can be journaled before it leaves (enrollment.rs).
/// `Service("UNAVAILABLE")` means the outcome is unknown; any other `Service` code is the issuer's signed refusal.
pub fn post(authority: &Authority, envelope: &Envelope, request_id: &str) -> Result<Reply, AccessError> {
    let body = envelope.to_json();
    if body.len() > 32_768 {
        return Err(AccessError::Malformed);
    }
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .max_redirects(0)
        .http_status_as_error(false)
        .timeout_global(Some(Duration::from_secs(15)))
        .build()
        .into();
    let mut response = agent.post(authority.access_url()).header("content-type", "application/json").send(&body[..]).map_err(unavailable)?;
    let json = response.headers().get("content-type").and_then(|v| v.to_str().ok()).is_some_and(|v| v.starts_with("application/json"));
    if ![200, 400].contains(&response.status().as_u16()) || !json {
        return Err(AccessError::Service("UNAVAILABLE".into()));
    }
    let bytes = response.body_mut().with_config().limit(70_000).read_to_vec().map_err(|_| AccessError::Malformed)?;
    Reply::verify(&Envelope::from_json(&bytes)?, authority, Some(request_id), now_ms())
}

/// Why a stream stopped. The first cause wins (`CommunityRelayEnding`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ending {
    Local,
    PeerUnreachable,
    PeerClosed,
    RelayClosed,
    Unacknowledged,
    Malformed,
}

/// Issues a relay ticket for a connection id (an operation-key-signed `relay-ticket` request).
pub type TicketProvider = Box<dyn Fn(&str) -> Result<RelayTicket, AccessError> + Send + Sync>;

const MAX_STREAMS: usize = 8;
const INBOX_FRAMES: usize = 16;
const BUFFER_BYTES: usize = 16 * 1024 * 1024;
const POLL: Duration = Duration::from_millis(20);
/// Leaky pacing below the relay's per-connection byte budget (~2 MB/s of JSON text).
const PACE_BYTES_PER_SEC: f64 = 2_000_000.0;

struct StreamState {
    peer: String,
    peer_connection: Option<String>,
    assembly: Assembly,
    assembly_deadline: Option<Instant>,
    inbox: VecDeque<Vec<u8>>,
    inbox_bytes: usize,
    ended: Option<Ending>,
    max_frame: usize,
}

struct State {
    closed: bool,
    outbound: VecDeque<String>,
    pending: HashMap<String, (String, Instant)>,
    acks: HashMap<String, Result<(), Ending>>,
    streams: HashMap<String, StreamState>,
    ticket: RelayTicket,
    renewing: Option<RelayTicket>,
    next_send: Instant,
    /// A receiving desktop: a peer's first fragment on an unknown channel opens a new incoming stream.
    host: bool,
    incoming: VecDeque<String>,
}

struct Shared {
    state: Mutex<State>,
    changed: Condvar,
    device_id: String,
    /// The key every ticket must carry: the operation key for a client, the host key for a receiver.
    key: String,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
}

fn end(state: &mut State, channel: &str, reason: Ending) {
    if let Some(s) = state.streams.get_mut(channel) {
        s.ended.get_or_insert(reason);
        s.inbox.clear();
        s.inbox_bytes = 0;
    }
}

fn close_all(state: &mut State) {
    state.closed = true;
    let channels: Vec<String> = state.streams.keys().cloned().collect();
    for c in channels {
        end(state, &c, Ending::RelayClosed);
    }
    for (id, _) in state.pending.drain() {
        state.acks.insert(id, Err(Ending::RelayClosed));
    }
}

type Socket = WebSocket<MaybeTlsStream<TcpStream>>;

fn set_timeout(socket: &Socket, timeout: Duration) {
    let tcp = match socket.get_ref() {
        MaybeTlsStream::Plain(s) => s,
        MaybeTlsStream::Rustls(s) => s.get_ref(),
        _ => return,
    };
    let _ = tcp.set_read_timeout(Some(timeout));
}

fn read_text(socket: &mut Socket) -> Result<String, AccessError> {
    loop {
        match socket.read().map_err(|_| AccessError::Service("RELAY_CLOSED".into()))? {
            Message::Text(text) => return Ok(text.to_string()),
            Message::Ping(_) | Message::Pong(_) => continue,
            _ => return Err(AccessError::Malformed),
        }
    }
}

/// One authenticated relay socket that carries up to eight streams.
pub struct RelayConnection {
    shared: Arc<Shared>,
    pub connection_id: String,
}

impl RelayConnection {
    /// Gets a ticket for a fresh connection id, connects with it, signs the challenge, waits for `ready`.
    pub fn open(authority: &Authority, own: &Authorization, tickets: TicketProvider, signer: &dyn Signer) -> Result<Self, AccessError> {
        let url = authority.relay_url();
        let host = &url["wss://".len()..url.len() - "/relay".len()];
        let address = (host, 443).to_socket_addrs().map_err(unavailable)?.next().ok_or(AccessError::Service("UNAVAILABLE".into()))?;
        let tcp = TcpStream::connect_timeout(&address, Duration::from_secs(10)).map_err(unavailable)?;
        Self::open_over(tcp, &url, own, tickets, signer, false)
    }

    /// The receiving side (`CommunityRelayHubConnection` with role host): tickets and the bind proof use the host key,
    /// and peers open streams to it, taken with [`RelayConnection::accept`].
    pub fn open_host(authority: &Authority, own: &Authorization, tickets: TicketProvider, signer: &dyn Signer) -> Result<Self, AccessError> {
        let url = authority.relay_url();
        let host = &url["wss://".len()..url.len() - "/relay".len()];
        let address = (host, 443).to_socket_addrs().map_err(unavailable)?.next().ok_or(AccessError::Service("UNAVAILABLE".into()))?;
        let tcp = TcpStream::connect_timeout(&address, Duration::from_secs(10)).map_err(unavailable)?;
        Self::open_over(tcp, &url, own, tickets, signer, true)
    }

    fn open_over(tcp: TcpStream, url: &str, own: &Authorization, tickets: TicketProvider, signer: &dyn Signer, host: bool) -> Result<Self, AccessError> {
        let key = if host { own.host_public_key.clone() } else { own.public_key.clone() };
        if crate::value::b64(&signer.public_key()) != key {
            return Err(AccessError::WrongCommunity);
        }
        let connection_id = new_id();
        let ticket = tickets(&connection_id)?;
        if ticket.community_id != own.community_id
            || ticket.enrollment_id != own.enrollment_id
            || ticket.device_id != own.device_id
            || ticket.connection_id != connection_id
            || ticket.public_key != key
            || ticket.expires_at <= now_ms()
            || ticket.lease_expires_at <= now_ms()
        {
            return Err(AccessError::WrongCommunity);
        }
        tcp.set_read_timeout(Some(Duration::from_secs(10))).map_err(|_| AccessError::Malformed)?;
        let mut request = url.into_client_request().map_err(|_| AccessError::Malformed)?;
        request.headers_mut().insert("Authorization", ticket.authorization_header().parse().map_err(|_| AccessError::Malformed)?);
        let config = tungstenite::protocol::WebSocketConfig::default().max_message_size(Some(MAX_MESSAGE)).max_frame_size(Some(MAX_MESSAGE));
        let (mut socket, _) =
            tungstenite::client_tls_with_config(request, tcp, Some(config), None).map_err(|_| AccessError::Service("RELAY_REFUSED".into()))?;

        let challenge = match RelayMessage::parse(&read_text(&mut socket)?) {
            Ok(RelayMessage::Challenge { ticket_id, connection_id: c, challenge }) if ticket_id == ticket.ticket_id && c == connection_id => challenge,
            _ => return Err(AccessError::Malformed),
        };
        let proof = bind_proof(&ticket, &challenge, signer, now_ms())?;
        socket.send(Message::Text(proof.into())).map_err(|_| AccessError::Service("RELAY_CLOSED".into()))?;
        match RelayMessage::parse(&read_text(&mut socket)?) {
            Ok(RelayMessage::Ready { connection_id: c, lease_expires_at }) if c == connection_id && lease_expires_at == ticket.lease_expires_at => {}
            _ => return Err(AccessError::Malformed),
        }
        set_timeout(&socket, POLL);
        let shared = Arc::new(Shared {
            state: Mutex::new(State {
                closed: false,
                outbound: VecDeque::new(),
                pending: HashMap::new(),
                acks: HashMap::new(),
                streams: HashMap::new(),
                ticket,
                renewing: None,
                next_send: Instant::now(),
                host,
                incoming: VecDeque::new(),
            }),
            changed: Condvar::new(),
            device_id: own.device_id.clone(),
            key,
        });
        let io = shared.clone();
        thread::Builder::new().name("agentstoz-relay-io".into()).spawn(move || pump(socket, io)).map_err(|_| AccessError::Malformed)?;
        let renew = shared.clone();
        let (own, id) = (own.clone(), connection_id.clone());
        thread::Builder::new()
            .name("agentstoz-relay-lease".into())
            .spawn(move || renew_leases(renew, tickets, own, id))
            .map_err(|_| AccessError::Malformed)?;
        Ok(RelayConnection { shared, connection_id })
    }

    pub fn is_closed(&self) -> bool {
        self.shared.lock().closed
    }

    /// A new client stream to `peer`. Its peer connection binds on the first reply.
    pub fn open_channel(&self, peer: &str) -> Result<RelayStream, AccessError> {
        let mut state = self.shared.lock();
        if state.closed || peer == self.shared.device_id || !crate::value::is_id(peer) || state.streams.len() >= MAX_STREAMS {
            return Err(AccessError::Malformed);
        }
        let channel = new_id();
        state.streams.insert(
            channel.clone(),
            StreamState {
                peer: peer.to_owned(),
                peer_connection: None,
                assembly: Assembly::default(),
                assembly_deadline: None,
                inbox: VecDeque::new(),
                inbox_bytes: 0,
                ended: None,
                max_frame: 16 * 1024,
            },
        );
        Ok(RelayStream { shared: self.shared.clone(), channel, peer: peer.to_owned(), own_connection: self.connection_id.clone(), sequence: Mutex::new(0) })
    }

    /// The next stream a peer opened to this receiver, or `None` after `timeout` or once the connection closed.
    pub fn accept(&self, timeout: Duration) -> Option<RelayStream> {
        let deadline = Instant::now() + timeout;
        let mut state = self.shared.lock();
        loop {
            if state.closed {
                return None;
            }
            if let Some(channel) = state.incoming.pop_front() {
                let Some(peer) = state.streams.get(&channel).map(|s| s.peer.clone()) else { continue };
                return Some(RelayStream { shared: self.shared.clone(), channel, peer, own_connection: self.connection_id.clone(), sequence: Mutex::new(0) });
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return None;
            }
            state = self.shared.changed.wait_timeout(state, left).unwrap_or_else(|e| e.into_inner()).0;
        }
    }

    pub fn close(&self) {
        let mut state = self.shared.lock();
        close_all(&mut state);
        self.shared.changed.notify_all();
    }
}

impl Drop for RelayConnection {
    fn drop(&mut self) {
        self.close();
    }
}

/// Renews two thirds into each lease (at most every 60 s). One `authorize` per lease; if the relay never
/// answers it, the lease lapses and the I/O thread closes the socket.
fn renew_leases(shared: Arc<Shared>, tickets: TicketProvider, own: Authorization, connection: String) {
    loop {
        let lease = {
            let state = shared.lock();
            if state.closed {
                return;
            }
            state.ticket.lease_expires_at
        };
        let wait = Duration::from_millis((lease.saturating_sub(now_ms()) * 2 / 3).clamp(1, 60_000));
        {
            let state = shared.lock();
            let (state, _) =
                shared.changed.wait_timeout_while(state, wait, |s| !s.closed && s.ticket.lease_expires_at == lease).unwrap_or_else(|e| e.into_inner());
            if state.closed {
                return;
            }
            if state.ticket.lease_expires_at != lease {
                continue;
            }
        }
        let next = tickets(&connection);
        let mut state = shared.lock();
        if state.closed {
            return;
        }
        match next {
            Ok(t) if t.connection_id == connection
                && t.device_id == own.device_id
                && t.public_key == shared.key
                && t.revision >= state.ticket.revision
                && t.lease_expires_at > now_ms() =>
            {
                state.outbound.push_back(authorize_message(&t));
                state.renewing = Some(t);
            }
            _ => close_all(&mut state),
        }
        shared.changed.notify_all();
        let left = Duration::from_millis(lease.saturating_sub(now_ms()).max(1));
        let (state, _) = shared.changed.wait_timeout_while(state, left, |s| !s.closed && s.ticket.lease_expires_at == lease).unwrap_or_else(|e| e.into_inner());
        if state.closed || state.ticket.lease_expires_at == lease {
            return; // Unanswered: the lease lapses and the I/O thread closes the socket.
        }
    }
}

fn pump(mut socket: Socket, shared: Arc<Shared>) {
    loop {
        // Queued messages (a stream's close fragment) still go out when the connection is closing.
        let (outbound, closing): (Vec<String>, bool) = {
            let mut state = shared.lock();
            (state.outbound.drain(..).collect(), state.closed)
        };
        let mut failed = false;
        for text in outbound {
            if socket.send(Message::Text(text.into())).is_err() {
                failed = true;
                break;
            }
        }
        if closing || failed {
            break;
        }
        let incoming = match socket.read() {
            Ok(Message::Text(text)) => Ok(Some(text.to_string())),
            Ok(Message::Ping(_) | Message::Pong(_)) => Ok(None),
            Err(tungstenite::Error::Io(e)) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => Ok(None),
            _ => Err(()),
        };
        let mut state = shared.lock();
        match incoming {
            Ok(Some(text)) => {
                if handle(&mut state, &shared.device_id, &text).is_err() {
                    close_all(&mut state);
                }
            }
            Ok(None) => {}
            Err(()) => close_all(&mut state),
        }
        expire(&mut state);
        shared.changed.notify_all();
    }
    {
        let mut state = shared.lock();
        close_all(&mut state);
    }
    shared.changed.notify_all();
    let _ = socket.close(None);
    let _ = socket.flush();
}

fn expire(state: &mut State) {
    if state.ticket.lease_expires_at <= now_ms() {
        close_all(state);
        return;
    }
    let now = Instant::now();
    let late: Vec<String> = state.pending.iter().filter(|(_, (_, d))| *d <= now).map(|(id, _)| id.clone()).collect();
    for id in late {
        if let Some((channel, _)) = state.pending.remove(&id) {
            state.acks.insert(id, Err(Ending::Unacknowledged));
            end(state, &channel, Ending::Unacknowledged);
        }
    }
    let stalled: Vec<String> = state.streams.iter().filter(|(_, s)| s.assembly_deadline.is_some_and(|d| d <= now)).map(|(c, _)| c.clone()).collect();
    for c in stalled {
        end(state, &c, Ending::Malformed);
    }
}

fn handle(state: &mut State, own_device: &str, text: &str) -> Result<(), FrameError> {
    match RelayMessage::parse(text)? {
        RelayMessage::Authorized { lease_expires_at } => {
            let next = state.renewing.take().filter(|t| t.lease_expires_at == lease_expires_at).ok_or(FrameError::Bad)?;
            state.ticket = next;
        }
        RelayMessage::Forwarded { id, reachable } => {
            // A late acknowledgement never restores an uncertain send.
            if let Some((channel, _)) = state.pending.remove(&id) {
                if reachable {
                    state.acks.insert(id, Ok(()));
                } else {
                    state.acks.insert(id, Err(Ending::PeerUnreachable));
                    end(state, &channel, Ending::PeerUnreachable);
                }
            }
        }
        RelayMessage::PeerEnded { from, from_connection } => {
            let ended: Vec<String> = state
                .streams
                .iter()
                .filter(|(_, s)| s.peer == from && s.peer_connection.as_deref() == Some(from_connection.as_str()))
                .map(|(c, _)| c.clone())
                .collect();
            for c in ended {
                end(state, &c, Ending::PeerClosed);
            }
        }
        RelayMessage::Data { from, from_connection, fragment, .. } => {
            if from == own_device {
                return Err(FrameError::Bad);
            }
            let channel = uuid_text(&fragment.channel);
            let aggregate: usize = state.streams.values().map(|s| s.assembly.buffered_bytes()).sum();
            // The client opens every stream. A receiver takes a peer's first fragment on an unknown channel as a new
            // stream only when it starts a frame of at most 16 KiB (a hello) and fewer than eight streams are open;
            // anything else on an unknown channel is ignored.
            if !state.streams.contains_key(&channel) {
                let opens = state.host
                    && !fragment.closed
                    && fragment.sequence == 0
                    && fragment.index == 0
                    && fragment.total <= 16 * 1024
                    && state.streams.len() < MAX_STREAMS;
                if !opens {
                    return Ok(());
                }
                state.streams.insert(
                    channel.clone(),
                    StreamState {
                        peer: from.clone(),
                        peer_connection: Some(from_connection.clone()),
                        assembly: Assembly::default(),
                        assembly_deadline: None,
                        inbox: VecDeque::new(),
                        inbox_bytes: 0,
                        ended: None,
                        max_frame: 16 * 1024,
                    },
                );
                state.incoming.push_back(channel.clone());
            }
            let Some(stream) = state.streams.get_mut(&channel) else { return Ok(()) };
            if stream.peer != from || stream.ended.is_some() {
                return Ok(());
            }
            let now = Instant::now();
            let ending = if *stream.peer_connection.get_or_insert_with(|| from_connection.clone()) != from_connection {
                Some(Ending::Malformed)
            } else if fragment.closed {
                Some(Ending::PeerClosed)
            } else {
                match stream.assembly.append(&fragment, stream.max_frame, now) {
                    Ok(Some(frame)) => {
                        stream.assembly_deadline = None;
                        if stream.inbox.len() >= INBOX_FRAMES || stream.inbox_bytes + frame.len() > BUFFER_BYTES {
                            Some(Ending::Malformed)
                        } else {
                            stream.inbox_bytes += frame.len();
                            stream.inbox.push_back(frame);
                            None
                        }
                    }
                    Ok(None) => {
                        stream.assembly_deadline.get_or_insert(now + ASSEMBLY_TIMEOUT);
                        (aggregate + fragment.payload.len() > BUFFER_BYTES).then_some(Ending::Malformed)
                    }
                    Err(_) => Some(Ending::Malformed),
                }
            };
            if let Some(reason) = ending {
                end(state, &channel, reason);
            }
        }
        RelayMessage::Challenge { .. } | RelayMessage::Ready { .. } => return Err(FrameError::Bad),
    }
    Ok(())
}

/// An ordered stream of whole frames to one peer device over the shared socket.
pub struct RelayStream {
    shared: Arc<Shared>,
    pub channel: String,
    pub peer: String,
    pub own_connection: String,
    sequence: Mutex<u64>,
}

impl RelayStream {
    pub fn set_max_frame(&self, value: usize) {
        if let Some(s) = self.shared.lock().streams.get_mut(&self.channel) {
            s.max_frame = value.clamp(1, MAXIMUM_FRAME);
        }
    }

    /// The peer's relay connection, known once it has replied (bound into protocol 6's answer).
    pub fn peer_connection(&self) -> Option<String> {
        self.shared.lock().streams.get(&self.channel).and_then(|s| s.peer_connection.clone())
    }

    pub fn ending(&self) -> Option<Ending> {
        self.shared.lock().streams.get(&self.channel).and_then(|s| s.ended)
    }

    /// The next whole frame, or `None` if none arrived within `timeout` (the stream stays open).
    pub fn receive(&self, timeout: Duration) -> Result<Option<Vec<u8>>, Ending> {
        let deadline = Instant::now() + timeout;
        let mut state = self.shared.lock();
        loop {
            let stream = state.streams.get_mut(&self.channel).ok_or(Ending::Local)?;
            if let Some(frame) = stream.inbox.pop_front() {
                stream.inbox_bytes -= frame.len();
                return Ok(Some(frame));
            }
            if let Some(reason) = stream.ended {
                return Err(reason);
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(None);
            }
            state = self.shared.changed.wait_timeout(state, left).unwrap_or_else(|e| e.into_inner()).0;
        }
    }

    /// Sends one frame; returns once the relay admitted every fragment.
    pub fn send(&self, frame: &[u8]) -> Result<(), Ending> {
        let mut sequence = self.sequence.lock().unwrap_or_else(|e| e.into_inner());
        let channel = uuid_bytes(&self.channel).ok_or(Ending::Malformed)?;
        {
            let state = self.shared.lock();
            let stream = state.streams.get(&self.channel).ok_or(Ending::Local)?;
            if let Some(reason) = stream.ended {
                return Err(reason);
            }
            if frame.len() > stream.max_frame {
                return Err(Ending::Malformed);
            }
        }
        for fragment in Fragment::split(channel, *sequence, frame).map_err(|_| Ending::Malformed)? {
            self.route(&fragment)?;
        }
        *sequence += 1;
        Ok(())
    }

    fn route(&self, fragment: &[u8]) -> Result<(), Ending> {
        let id = new_id();
        let text = data_message(&self.peer, &id, fragment);
        let mut state = self.shared.lock();
        let now = Instant::now();
        let scheduled = state.next_send.max(now);
        state.next_send = scheduled + Duration::from_secs_f64((text.len() + 256) as f64 / PACE_BYTES_PER_SEC);
        if scheduled > now {
            drop(state);
            thread::sleep(scheduled - now);
            state = self.shared.lock();
        }
        if state.closed || state.pending.len() >= 32 {
            return Err(Ending::RelayClosed);
        }
        if let Some(reason) = state.streams.get(&self.channel).and_then(|s| s.ended) {
            return Err(reason);
        }
        state.outbound.push_back(text);
        state.pending.insert(id.clone(), (self.channel.clone(), Instant::now() + ACK_TIMEOUT));
        loop {
            if let Some(result) = state.acks.remove(&id) {
                return result;
            }
            state = self.shared.changed.wait(state).unwrap_or_else(|e| e.into_inner());
        }
    }

    /// Ends this stream here and tells the peer, without waiting for admission.
    pub fn cancel(&self) {
        let mut state = self.shared.lock();
        let already = state.streams.get(&self.channel).is_none_or(|s| s.ended.is_some());
        end(&mut state, &self.channel, Ending::Local);
        if !already && !state.closed {
            if let Some(channel) = uuid_bytes(&self.channel) {
                state.outbound.push_back(data_message(&self.peer, &new_id(), &Fragment::close(channel)));
            }
        }
        self.shared.changed.notify_all();
    }
}

impl Drop for RelayStream {
    fn drop(&mut self) {
        self.cancel();
        self.shared.lock().streams.remove(&self.channel);
    }
}

#[cfg(test)]
mod tests {
    //! Against a local relay that behaves like relayHub.ts (challenge → proof → ready, `forwarded`, routing).
    use super::*;
    use crate::access::DeviceKind;
    use crate::value::{b64, unb64};
    use p256::ecdsa::signature::{Signer as _, Verifier};
    use p256::ecdsa::{Signature, SigningKey};
    use serde_json::{json, Value};
    use std::net::TcpListener;

    struct Key(SigningKey);
    impl Signer for Key {
        fn public_key(&self) -> [u8; 65] {
            self.0.verifying_key().to_encoded_point(false).as_bytes().try_into().unwrap()
        }
        fn sign(&self, m: &[u8]) -> Result<[u8; 64], AccessError> {
            let s: Signature = self.0.sign(m);
            Ok(s.to_bytes().into())
        }
    }

    const ME: &str = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const MAC: &str = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const MAC_CONN: &str = "40000000-0000-4000-8000-000000000007";

    fn own(key: &Key) -> Authorization {
        Authorization {
            version: 1,
            authentication_policy: None,
            community_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa".into(),
            profile_id: "51c574e8-2109-4065-92e0-66523c206fe8".into(),
            enrollment_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb".into(),
            device_id: ME.into(),
            device_kind: DeviceKind::Desktop,
            name: "2호".into(),
            host_public_key: String::new(),
            public_key: b64(&key.public_key()),
            biometric_public_key: String::new(),
            control_key: None,
            agent_device_id: None,
            capabilities: vec!["screen.view".into()],
            revision: 1,
            key_epoch: 1,
            issued_at: 0,
            expires_at: now_ms() + 90_000,
            envelope: Envelope { payload: "e30".into(), signature: "AA".into() },
        }
    }

    fn ticket(own: &Authorization, connection: &str, lease_ms: u64) -> RelayTicket {
        let now = now_ms();
        RelayTicket {
            ticket_id: "t".into(),
            community_id: own.community_id.clone(),
            enrollment_id: own.enrollment_id.clone(),
            device_id: own.device_id.clone(),
            connection_id: connection.into(),
            public_key: own.public_key.clone(),
            revision: 1,
            issued_at: now,
            expires_at: now + lease_ms.min(30_000),
            lease_expires_at: now + lease_ms,
            // The fixture relay reads the connection and lease back from this stand-in payload.
            envelope: Envelope { payload: b64(format!("{connection}|{}", now + lease_ms).as_bytes()), signature: "c2ln".into() },
        }
    }

    /// One accepted socket. `script` gets each client message and returns what the relay sends back.
    fn fixture_relay(key: [u8; 65], script: impl Fn(&Value) -> Vec<String> + Send + 'static) -> (TcpStream, thread::JoinHandle<Vec<Value>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (tcp, _) = listener.accept().unwrap();
            let mut header = None;
            let mut ws = tungstenite::accept_hdr(tcp, |req: &tungstenite::handshake::server::Request, res| {
                header = req.headers().get("Authorization").map(|v| v.to_str().unwrap().to_owned());
                Ok(res)
            })
            .unwrap();
            let auth = header.expect("Authorization header");
            let payload = auth.strip_prefix("AgentsToZ ").unwrap().split('.').next().unwrap().to_owned();
            let text = String::from_utf8(unb64(&payload, 200).unwrap()).unwrap();
            let (connection, lease) = text.split_once('|').unwrap();
            let (connection, lease) = (connection.to_owned(), lease.parse::<u64>().unwrap());
            let challenge = b64(&[5u8; 32]);
            ws.send(Message::Text(json!({"type":"challenge","ticketId":"t","connectionId":connection,"challenge":challenge}).to_string().into()))
                .unwrap();
            let proof: Value = serde_json::from_str(ws.read().unwrap().to_text().unwrap()).unwrap();
            let bytes = serde_json::to_vec(&json!(["agentstoz.relay.bind/v2", "t", connection, challenge])).unwrap();
            let sig = Signature::from_slice(&unb64(proof["signature"].as_str().unwrap(), 86).unwrap()).unwrap();
            p256::ecdsa::VerifyingKey::from_sec1_bytes(&key).unwrap().verify(&bytes, &sig).expect("bind proof verifies");
            ws.send(Message::Text(json!({"type":"ready","connectionId":connection,"leaseExpiresAt":lease}).to_string().into())).unwrap();
            let mut seen = Vec::new();
            while let Ok(Message::Text(text)) = ws.read() {
                let frame: Value = serde_json::from_str(&text).unwrap();
                for reply in script(&frame) {
                    if ws.send(Message::Text(reply.into())).is_err() {
                        break;
                    }
                }
                seen.push(frame);
            }
            seen
        });
        (TcpStream::connect(address).unwrap(), server)
    }

    fn open(key: &Key, lease_ms: u64, script: impl Fn(&Value) -> Vec<String> + Send + 'static) -> (RelayConnection, thread::JoinHandle<Vec<Value>>) {
        let me = own(key);
        let provider_me = me.clone();
        let tickets: TicketProvider = Box::new(move |c| Ok(ticket(&provider_me, c, lease_ms)));
        let (tcp, server) = fixture_relay(key.public_key(), script);
        (RelayConnection::open_over(tcp, "ws://127.0.0.1/relay", &me, tickets, key, false).unwrap(), server)
    }

    fn mac_reply(frame: &Value) -> Vec<String> {
        if frame["type"] != "data" {
            return Vec::new(); // e.g. a lease renewal this relay never answers
        }
        let mut out = vec![json!({"type":"forwarded","id":frame["id"],"reachable":true}).to_string()];
        let fragment = Fragment::decode(&unb64(frame["ciphertext"].as_str().unwrap(), 250_000).unwrap()).unwrap();
        if !fragment.closed {
            for part in Fragment::split(fragment.channel, fragment.sequence, &[b"echo:".as_slice(), &fragment.payload].concat()).unwrap() {
                out.push(json!({"type":"data","from":MAC,"fromConnection":MAC_CONN,"id":new_id(),"ciphertext":b64(&part)}).to_string());
            }
        }
        out
    }

    fn last_fragment(seen: &[Value]) -> Fragment {
        Fragment::decode(&unb64(seen.last().unwrap()["ciphertext"].as_str().unwrap(), 250_000).unwrap()).unwrap()
    }

    #[test]
    fn binds_with_the_ticket_key_then_carries_frames_both_ways() {
        let key = Key(SigningKey::from_slice(&[3u8; 32]).unwrap());
        let (connection, server) = open(&key, 90_000, mac_reply);
        let stream = connection.open_channel(MAC).unwrap();
        stream.send(b"hello").unwrap();
        assert_eq!(stream.receive(Duration::from_secs(5)).unwrap().unwrap(), b"echo:hello");
        assert_eq!(stream.peer_connection().as_deref(), Some(MAC_CONN));
        assert_eq!(stream.receive(Duration::from_millis(50)), Ok(None), "a quiet wait is not an ending");
        drop(stream);
        connection.close();
        let seen = server.join().unwrap();
        assert_eq!(seen[0]["to"], MAC);
        assert!(last_fragment(&seen).closed, "a local end tells the peer");
    }

    #[test]
    fn an_unreachable_peer_or_a_missing_admission_ends_the_stream() {
        let key = Key(SigningKey::from_slice(&[4u8; 32]).unwrap());
        let (connection, server) = open(&key, 90_000, |f| vec![json!({"type":"forwarded","id":f["id"],"reachable":false}).to_string()]);
        let stream = connection.open_channel(MAC).unwrap();
        assert_eq!(stream.send(b"x"), Err(Ending::PeerUnreachable));
        assert_eq!(stream.send(b"y"), Err(Ending::PeerUnreachable), "the first cause stays");
        drop(stream);
        drop(connection);
        server.join().unwrap();

        let (connection, server) = open(&key, 90_000, |_| Vec::new());
        let stream = connection.open_channel(MAC).unwrap();
        let started = Instant::now();
        assert_eq!(stream.send(b"x"), Err(Ending::Unacknowledged));
        assert!(started.elapsed() >= ACK_TIMEOUT);
        drop(stream);
        drop(connection);
        server.join().unwrap();
    }

    #[test]
    fn peer_ended_closes_that_peers_bound_stream() {
        let key = Key(SigningKey::from_slice(&[5u8; 32]).unwrap());
        // Like the Mac's inbox, an ending discards unread frames, so the peer ends only on the second message.
        let count = std::sync::atomic::AtomicUsize::new(0);
        let (connection, server) = open(&key, 90_000, move |f| {
            if count.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0 {
                return mac_reply(f);
            }
            vec![
                json!({"type":"forwarded","id":f["id"],"reachable":true}).to_string(),
                json!({"type":"peer-ended","from":MAC,"fromConnection":MAC_CONN}).to_string(),
            ]
        });
        let stream = connection.open_channel(MAC).unwrap();
        stream.send(b"hi").unwrap();
        assert_eq!(stream.receive(Duration::from_secs(5)).unwrap().unwrap(), b"echo:hi");
        let _ = stream.send(b"bye");
        assert_eq!(stream.receive(Duration::from_secs(5)), Err(Ending::PeerClosed));
        drop(stream);
        drop(connection);
        server.join().unwrap();
    }

    #[test]
    fn the_connection_closes_when_an_unanswered_renewal_lets_the_lease_lapse() {
        let key = Key(SigningKey::from_slice(&[6u8; 32]).unwrap());
        // Each ticket lasts 1.5 s and this relay never answers `authorize`.
        let (connection, server) = open(&key, 1_500, mac_reply);
        let stream = connection.open_channel(MAC).unwrap();
        assert_eq!(stream.receive(Duration::from_secs(5)), Err(Ending::RelayClosed));
        assert!(connection.is_closed());
        drop(stream);
        drop(connection);
        let seen = server.join().unwrap();
        assert_eq!(seen.iter().filter(|m| m["type"] == "authorize").count(), 1, "one renewal per lease");
    }

    /// A relay for two sockets that routes `data` between them like relayHub.ts: an ack to the sender, the fragment to
    /// the peer with the sender's device and connection. `peers` are (bind key, device id) in connection order; the
    /// caller connects to the returned address once per peer, in that order. Setting the flag stops it.
    fn fixture_hub(peers: Vec<([u8; 65], String)>) -> (std::net::SocketAddr, Arc<std::sync::atomic::AtomicBool>) {
        use std::sync::atomic::{AtomicBool, Ordering};
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        type Queue = Arc<Mutex<VecDeque<String>>>;
        let queues: Vec<Queue> = peers.iter().map(|_| Arc::new(Mutex::new(VecDeque::new()))).collect();
        let routes: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
        let stop_hub = stop.clone();
        thread::spawn(move || {
            for (index, (key, device)) in peers.into_iter().enumerate() {
                let (tcp, _) = listener.accept().unwrap();
                let mut header = None;
                let mut ws = tungstenite::accept_hdr(tcp, |req: &tungstenite::handshake::server::Request, res| {
                    header = req.headers().get("Authorization").map(|v| v.to_str().unwrap().to_owned());
                    Ok(res)
                })
                .unwrap();
                let payload = header.unwrap().strip_prefix("AgentsToZ ").unwrap().split('.').next().unwrap().to_owned();
                let text = String::from_utf8(unb64(&payload, 200).unwrap()).unwrap();
                let (connection, lease) = text.split_once('|').unwrap();
                let (connection, lease) = (connection.to_owned(), lease.parse::<u64>().unwrap());
                let challenge = b64(&[9u8; 32]);
                ws.send(Message::Text(json!({"type":"challenge","ticketId":"t","connectionId":connection,"challenge":challenge}).to_string().into()))
                    .unwrap();
                let proof: Value = serde_json::from_str(ws.read().unwrap().to_text().unwrap()).unwrap();
                let bytes = serde_json::to_vec(&json!(["agentstoz.relay.bind/v2", "t", connection, challenge])).unwrap();
                let sig = Signature::from_slice(&unb64(proof["signature"].as_str().unwrap(), 86).unwrap()).unwrap();
                p256::ecdsa::VerifyingKey::from_sec1_bytes(&key).unwrap().verify(&bytes, &sig).expect("bound with the expected key");
                ws.send(Message::Text(json!({"type":"ready","connectionId":connection,"leaseExpiresAt":lease}).to_string().into())).unwrap();
                routes.lock().unwrap().push((device, connection));
                let _ = ws.get_ref().set_read_timeout(Some(Duration::from_millis(5)));
                let (stop, queues, routes) = (stop_hub.clone(), queues.clone(), routes.clone());
                thread::spawn(move || {
                    while !stop.load(Ordering::SeqCst) {
                        let out: Vec<String> = queues[index].lock().unwrap().drain(..).collect();
                        for text in out {
                            if ws.send(Message::Text(text.into())).is_err() {
                                return;
                            }
                        }
                        let text = match ws.read() {
                            Ok(Message::Text(t)) => t.to_string(),
                            Ok(_) => continue,
                            Err(tungstenite::Error::Io(e)) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => continue,
                            Err(_) => return,
                        };
                        let frame: Value = serde_json::from_str(&text).unwrap();
                        if frame["type"] != "data" {
                            continue;
                        }
                        let routes = routes.lock().unwrap().clone();
                        let (from, from_connection) = routes[index].clone();
                        let target = routes.iter().position(|(d, _)| frame["to"] == d.as_str());
                        queues[index].lock().unwrap().push_back(json!({"type":"forwarded","id":frame["id"],"reachable":target.is_some()}).to_string());
                        if let Some(t) = target {
                            queues[t].lock().unwrap().push_back(
                                json!({"type":"data","from":from,"fromConnection":from_connection,"id":new_id(),"ciphertext":frame["ciphertext"]}).to_string(),
                            );
                        }
                    }
                });
            }
        });
        (address, stop)
    }

    #[test]
    fn a_receiver_ignores_unknown_channels_unless_it_is_a_host_and_the_fragment_starts_a_hello() {
        let mut state = State {
            closed: false,
            outbound: VecDeque::new(),
            pending: HashMap::new(),
            acks: HashMap::new(),
            streams: HashMap::new(),
            ticket: ticket(&own(&Key(SigningKey::from_slice(&[7u8; 32]).unwrap())), MAC_CONN, 90_000),
            renewing: None,
            next_send: Instant::now(),
            host: false,
            incoming: VecDeque::new(),
        };
        let data = |channel: u8, sequence: u64, frame: &[u8]| {
            let part = Fragment::split([channel; 16], sequence, frame).unwrap().remove(0);
            json!({"type":"data","from":MAC,"fromConnection":MAC_CONN,"id":new_id(),"ciphertext":b64(&part)}).to_string()
        };
        handle(&mut state, ME, &data(1, 0, b"hello")).unwrap();
        assert!(state.streams.is_empty(), "a client opens every stream itself");
        state.host = true;
        handle(&mut state, ME, &data(1, 1, b"late")).unwrap();
        handle(&mut state, ME, &data(2, 0, &vec![0u8; 16 * 1024 + 1])).unwrap();
        assert!(state.streams.is_empty(), "a later sequence or an oversized first frame opens nothing");
        for c in 0..10u8 {
            handle(&mut state, ME, &data(10 + c, 0, b"hello")).unwrap();
        }
        assert_eq!((state.streams.len(), state.incoming.len()), (MAX_STREAMS, MAX_STREAMS), "at most eight streams");
        let first = &state.streams[&state.incoming[0]];
        assert_eq!((first.peer.as_str(), first.peer_connection.as_deref(), first.inbox.len()), (MAC, Some(MAC_CONN), 1));
    }

    #[test]
    fn a_windows_receiver_accepts_a_viewer_over_the_relay_then_streams_and_takes_input() {
        use crate::channel::RecordType;
        use crate::client::ClientHandshake;
        use crate::host::{Binding, HostHandshake, NonceCache};
        use crate::media::{ControlMessage, InputAvailability, InputEvent, SessionGrant, VideoFrame};
        use crate::session::tests::{quiet, FakeScreen, Idle, Recorder};
        use crate::session::{FrameLink, HoldMode, InputHold, InputReceiver, Outcome, Plan, Session};
        use std::sync::atomic::{AtomicBool, Ordering};

        let f: Value = serde_json::from_str(include_str!("../tests/fixtures/access-v2-fixture.json")).unwrap();
        let s = |path: &[&str]| path.iter().fold(&f, |v, k| &v[*k]).as_str().unwrap().to_owned();
        let authority =
            Authority::new("https://agentstoz-screen-community.agentstoz-screen-community.workers.dev", &s(&["keys", "issuer"]), &s(&["ids", "profile"]))
                .unwrap();
        let t = f["now"].as_u64().unwrap() + 1_000;
        let verified = |name: &str| Reply::verify(&Envelope::from_value(&f[name]).unwrap(), &authority, None, t).unwrap().authorization(&authority, t).unwrap();
        // The fixture's receiving desktop plays this PC; the fixture's Windows viewer is the controller.
        let (viewer_auth, receiver_auth) = (verified("authorization"), verified("macAuthorization"));
        let seed = |name: &str| Key(SigningKey::from_slice(&crate::sha256(s(&["seeds", name]).as_bytes())).unwrap());
        let (operation, host_key) = (seed("windowsOperation"), seed("macHost"));

        let (address, stop) =
            fixture_hub(vec![(host_key.public_key(), receiver_auth.device_id.clone()), (operation.public_key(), viewer_auth.device_id.clone())]);
        let mut host_ticket_own = receiver_auth.clone();
        host_ticket_own.public_key = receiver_auth.host_public_key.clone();
        let host_tickets: TicketProvider = Box::new(move |c| Ok(ticket(&host_ticket_own, c, 90_000)));
        // A host refuses to bind with any key but its host key.
        let elsewhere = TcpListener::bind("127.0.0.1:0").unwrap();
        assert!(RelayConnection::open_over(TcpStream::connect(elsewhere.local_addr().unwrap()).unwrap(), "ws://x/relay", &receiver_auth, Box::new(|_| Err(AccessError::Malformed)), &operation, true).is_err());
        let host = RelayConnection::open_over(TcpStream::connect(address).unwrap(), "ws://127.0.0.1/relay", &receiver_auth, host_tickets, &host_key, true).unwrap();
        let viewer_own = viewer_auth.clone();
        let viewer_tickets: TicketProvider = Box::new(move |c| Ok(ticket(&viewer_own, c, 90_000)));
        let viewer = RelayConnection::open_over(TcpStream::connect(address).unwrap(), "ws://127.0.0.1/relay", &viewer_auth, viewer_tickets, &operation, false).unwrap();

        // Protocol 6 over the relay.
        let wait = Duration::from_secs(5);
        let client_stream = viewer.open_channel(&receiver_auth.device_id).unwrap();
        let client = ClientHandshake::new(&authority, &viewer_auth, &receiver_auth, &operation, &client_stream.channel, &viewer.connection_id, true, t).unwrap();
        client_stream.send(&client.hello).unwrap();
        let incoming = host.accept(wait).expect("the viewer's hello opens a stream");
        assert_eq!(incoming.peer, viewer_auth.device_id);
        let hello = incoming.receive(wait).unwrap().unwrap();
        let replay = NonceCache::default();
        let responder = HostHandshake::new(&authority, &receiver_auth, &host_key, &replay).unwrap();
        let binding = Binding::new(&incoming.channel, &incoming.peer_connection().unwrap(), &host.connection_id).unwrap();
        let admitted = |_: &Authorization, _: Option<&crate::access::UseSession>| Ok(());
        let (answer, pending) = responder.respond(&hello, binding.clone(), &admitted, t).unwrap();
        assert!(responder.respond(&hello, binding, &admitted, t).is_err(), "a replayed hello is refused");
        incoming.send(&answer).unwrap();
        let answer = client_stream.receive(wait).unwrap().unwrap();
        let (finish, mut device, client_admission) = client.finish(&answer, &client_stream.peer_connection().unwrap(), &authority, &operation, t).unwrap();
        assert!(client_admission.can_control && client_admission.desktop_trust);
        client_stream.send(&finish).unwrap();
        let (channel, admission) = pending.confirm(&incoming.receive(wait).unwrap().unwrap(), t).unwrap();
        assert!(admission.can_control && admission.desktop_trust && !admission.is_mobile());
        let max = crate::relay::MAXIMUM_FRAME;
        incoming.set_max_frame(max);
        client_stream.set_max_frame(max);

        // The session: limits first, synthetic H.264 frames out, input in, released when the viewer leaves.
        let events = Arc::new(Mutex::new(Vec::new()));
        let input = InputReceiver::new(
            Box::new(Recorder(events.clone())),
            Arc::new(Idle(Mutex::new(quiet()))),
            InputHold::new(HoldMode::Remote),
            Arc::new(AtomicBool::new(true)),
        );
        let link: Arc<dyn FrameLink> = Arc::new(incoming);
        let session = Session::new(link, channel, Plan::decide(&admission, true, true), Some(input));
        let runner = thread::spawn(move || session.run(Box::new(FakeScreen { frames: 3, keyframe_asked: Arc::new(AtomicBool::new(false)) })));
        let (mut controls, mut videos) = (Vec::new(), Vec::new());
        let until = Instant::now() + wait;
        while videos.len() < 3 && Instant::now() < until {
            if let Some(record) = client_stream.receive(Duration::from_millis(100)).unwrap() {
                match device.open(&record).unwrap() {
                    (RecordType::Control, p) => controls.push(ControlMessage::decode(&p).unwrap()),
                    (RecordType::Video, p) => videos.push(VideoFrame::decode(&p).unwrap()),
                    (other, _) => panic!("unexpected {other:?}"),
                }
            }
        }
        assert_eq!(controls[0], ControlMessage::SessionLimits { grant: SessionGrant::Control, idle: 3600, maximum: 28_800 });
        assert_eq!(controls[1], ControlMessage::InputAvailability(InputAvailability::Ready));
        assert_eq!(videos.len(), 3);
        assert!(videos[0].is_keyframe && videos[0].parameter_sets.len() == 2 && !videos[1].is_keyframe);
        client_stream.send(&device.seal(RecordType::Input, &InputEvent::Button { button: crate::media::MouseButton::Left, down: true }.encode()).unwrap()).unwrap();
        let until = Instant::now() + wait;
        while events.lock().unwrap().is_empty() && Instant::now() < until {
            thread::sleep(Duration::from_millis(20));
        }
        client_stream.send(&device.seal(RecordType::Close, &[]).unwrap()).unwrap();
        assert_eq!(runner.join().unwrap(), Outcome::PeerLeft);
        assert_eq!(
            *events.lock().unwrap(),
            [
                InputEvent::Button { button: crate::media::MouseButton::Left, down: true },
                InputEvent::Button { button: crate::media::MouseButton::Left, down: false }
            ],
            "what the viewer held is released when it leaves"
        );
        stop.store(true, Ordering::SeqCst);
        drop(client_stream);
        viewer.close();
        host.close();
    }
}
