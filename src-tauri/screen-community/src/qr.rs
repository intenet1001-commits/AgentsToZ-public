//! One 「iPhone·iPad 직접 등록 · QR」 window on this PC (`ScreenService.startRegistration` / `RegistrationHost`):
//! a TCP listener on the local network, announced as the QR's nearby service, that accepts exactly one request naming
//! the QR's code within 120 seconds. A verified request waits up to 180 seconds for the person here to compare the
//! six digits and approve with Windows Hello; anything else refuses it.

use std::net::{IpAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use crate::access::Signer;
use crate::phone::{accept, Attester, Code, Framed, Invite, Pending, Private, Role, Window, CODE_LIFETIME, DECISION_LIFETIME, MAX_FRAME, REQUEST_DEADLINE};

pub type Request = Pending<Private<Framed<TcpStream>>>;

/// What announcing the service returns: kept for as long as the window listens, dropped to withdraw it.
pub type Announce = Box<dyn FnOnce(&str, u16) -> Result<Box<dyn Send>, String> + Send>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum QrPhase {
    /// Showing the QR, waiting for the phone.
    Waiting,
    /// A verified request: compare these digits on both screens.
    Confirm { sas: String, device_name: String, device_model: String },
    /// Over (approved, refused, expired, cancelled or failed).
    Closed,
}

struct Inner {
    window: Mutex<Window>,
    stop: AtomicBool,
    request: Mutex<Option<(Request, Instant)>>,
    closed: AtomicBool,
}

pub struct QrHost {
    inner: Arc<Inner>,
    pub text: String,
    pub opened: Instant,
    pub port: u16,
}

/// Local network peers only, as the Mac's NWListener on the local link: private, link-local or this PC itself.
pub fn is_local_peer(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_private() || v4.is_link_local() || v4.is_loopback(),
        IpAddr::V6(v6) => v6.is_loopback() || (v6.segments()[0] & 0xffc0) == 0xfe80 || (v6.segments()[0] & 0xfe00) == 0xfc00,
    }
}

impl QrHost {
    pub fn open(fingerprint: [u8; 32], pc_name: &str, host_name: &str, signer: Arc<dyn Signer + Send + Sync>, attester: Arc<dyn Attester>, announce: Announce) -> Result<Self, String> {
        let code = Code::generate();
        let text = Invite::new(fingerprint, &code, pc_name, host_name).map_err(|e| format!("QR_{e:?}"))?.text();
        let listener = TcpListener::bind("0.0.0.0:0").map_err(|_| "QR_LISTEN")?;
        listener.set_nonblocking(true).map_err(|_| "QR_LISTEN")?;
        let port = listener.local_addr().map_err(|_| "QR_LISTEN")?.port();
        let service = crate::phone::registration_service(&code.id);
        let announcement = announce(&service, port)?;
        let opened = Instant::now();
        let inner = Arc::new(Inner {
            window: Mutex::new(Window::new(Code::from_parts(code.id, *code.qr_secret()), fingerprint, opened)),
            stop: AtomicBool::new(false),
            request: Mutex::new(None),
            closed: AtomicBool::new(false),
        });
        let worker = inner.clone();
        thread::Builder::new()
            .name("agentstoz-screen-qr".into())
            .spawn(move || {
                let _announcement = announcement;
                listen(&worker, listener, code, &*signer, &*attester);
            })
            .map_err(|_| "QR_THREAD")?;
        Ok(QrHost { inner, text, opened, port })
    }

    /// The phase now; a request left waiting past 180 s is refused here.
    pub fn phase(&self) -> QrPhase {
        let expired = {
            let request = self.inner.request.lock().unwrap_or_else(|e| e.into_inner());
            match request.as_ref() {
                Some((pending, at)) if at.elapsed() <= DECISION_LIFETIME => {
                    let r = &pending.acceptance.record;
                    return QrPhase::Confirm { sas: pending.acceptance.sas.clone(), device_name: r.device_name.clone(), device_model: r.device_model.clone() };
                }
                Some(_) => true,
                None => false,
            }
        };
        if expired {
            self.close(); // refuses the request
        }
        let open = self.inner.window.lock().unwrap_or_else(|e| e.into_inner()).is_open(Instant::now());
        if self.inner.closed.load(Ordering::SeqCst) || !open {
            QrPhase::Closed
        } else {
            QrPhase::Waiting
        }
    }

    /// When the QR stops being accepted (120 s after it was shown).
    pub fn expires_in(&self) -> Duration {
        CODE_LIFETIME.saturating_sub(self.opened.elapsed())
    }

    /// The verified request, for approval, while its 180 s last.
    pub fn take_request(&self) -> Option<Request> {
        let taken = self.inner.request.lock().unwrap_or_else(|e| e.into_inner()).take();
        self.close();
        taken.filter(|(_, at)| at.elapsed() <= DECISION_LIFETIME).map(|(p, _)| p)
    }

    /// Ends the window; a waiting request is refused.
    pub fn close(&self) {
        self.inner.closed.store(true, Ordering::SeqCst);
        self.inner.stop.store(true, Ordering::SeqCst);
        self.inner.window.lock().unwrap_or_else(|e| e.into_inner()).close();
        if let Some((p, _)) = self.inner.request.lock().unwrap_or_else(|e| e.into_inner()).take() {
            p.refuse();
        }
    }
}

impl Drop for QrHost {
    fn drop(&mut self) {
        self.close();
    }
}

fn listen(inner: &Inner, listener: TcpListener, code: Code, signer: &dyn Signer, attester: &dyn Attester) {
    while !inner.stop.load(Ordering::SeqCst) && inner.window.lock().unwrap_or_else(|e| e.into_inner()).is_open(Instant::now()) {
        let (stream, peer) = match listener.accept() {
            Ok(s) => s,
            Err(_) => {
                thread::sleep(Duration::from_millis(50));
                continue;
            }
        };
        if !is_local_peer(peer.ip()) || stream.set_nonblocking(false).is_err() {
            continue;
        }
        let _ = stream.set_read_timeout(Some(REQUEST_DEADLINE));
        let _ = stream.set_write_timeout(Some(REQUEST_DEADLINE));
        let frames = Private::new(Framed::new(stream, MAX_FRAME), &code, Role::Mac);
        let now_secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        if let Ok(pending) = accept(frames, &inner.window, attester, signer, now_secs) {
            if inner.stop.load(Ordering::SeqCst) {
                pending.refuse();
            } else {
                *inner.request.lock().unwrap_or_else(|e| e.into_inner()) = Some((pending, Instant::now()));
            }
            return;
        }
    }
}
