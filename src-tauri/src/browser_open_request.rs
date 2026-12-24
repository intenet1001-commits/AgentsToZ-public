//! Bounded, in-memory requests from trusted app windows to a specific personal browser Space.
//! No URLs enter events, logs, storage, or app window addresses.
use std::collections::VecDeque;
use std::sync::{mpsc,Mutex,OnceLock};
use std::sync::atomic::{AtomicU64,Ordering};
use std::time::{Duration,Instant};

const OPEN_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_REQUESTS: usize = 4;

struct Pending {
    id: u64,
    target: String,
    session_id: String,
    url: String,
    claimed: bool,
    created: Instant,
    reply: mpsc::SyncSender<bool>,
}
type RequestQueue = VecDeque<Pending>;
static REQUESTS: OnceLock<Mutex<RequestQueue>> = OnceLock::new();
static NEXT: AtomicU64 = AtomicU64::new(1);

fn requests() -> &'static Mutex<RequestQueue> {
    REQUESTS.get_or_init(|| Mutex::new(VecDeque::new()))
}
fn valid_space(session_id: &str) -> bool {
    session_id == "agentstoz-browser-hub"
        || crate::workroom_browser::personal_space_profile(session_id).is_some()
}
fn window_allowed(label:&str)->bool {label=="main"||label==crate::browser_window::LABEL}
fn trusted_page(label:&str,page:&tauri::Url)->bool {
    window_allowed(label)&&page.scheme()=="tauri"&&page.host_str()==Some("localhost")&&matches!(page.path(),""|"/"|"/index.html")
}
fn trusted_window(window:&tauri::WebviewWindow)->bool {
    window.url().ok().is_some_and(|page|trusted_page(window.label(),&page))
}
fn valid_url(value:&str)->bool {
    value.len()<=2048 && !value.chars().any(char::is_control) && tauri::Url::parse(value).ok().is_some_and(|url|
        matches!(url.scheme(),"http"|"https")&&url.host_str().is_some()&&url.username().is_empty()&&url.password().is_none())
}
#[derive(serde::Serialize)]
pub(crate) struct BrowserOpenRequest {id:u64,url:String}

/// A timeout after the window claims the request is an unknown outcome.
#[tauri::command]
pub(crate) async fn browser_open_request(
    window: tauri::WebviewWindow,
    target: String,
    session_id: String,
    url: String,
) -> Result<(), String> {
    if !trusted_window(&window) || !window_allowed(&target) || !valid_space(&session_id) || !valid_url(&url) {
        return Err("브라우저 열기 요청을 확인해 주세요.".into());
    }
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let (reply, rx) = mpsc::sync_channel(1);
    {
        let mut queue = requests().lock().map_err(|_| "브라우저 요청 상태를 확인하지 못했습니다.")?;
        let pending = Pending {id, target, session_id, url, claimed: false, created: Instant::now(), reply};
        if !enqueue(&mut queue, pending) {
            return Err("브라우저 열기 대기열이 가득 찼습니다.".into());
        }
    }
    let result = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(OPEN_TIMEOUT)).await;
    let never_claimed = requests().lock().ok().is_some_and(|mut queue| {
        let index = queue.iter().position(|request| request.id == id);
        index.and_then(|index| queue.remove(index)).is_some_and(|request| !request.claimed)
    });
    match result {
        Ok(Ok(true)) => Ok(()),
        Ok(Ok(false)) => Err("브라우저가 페이지를 열지 못했습니다. 기존 탭과 제어권을 확인해 주세요.".into()),
        _ if never_claimed => Err("시간 안에 브라우저 열기를 시작하지 못했습니다.".into()),
        _ => Err("브라우저 열기 결과를 확인하지 못했습니다. 다시 누르기 전에 브라우저를 확인해 주세요.".into()),
    }
}

/// Only the addressed window may claim the oldest request for the Space it is showing.
#[tauri::command]
pub(crate) fn browser_open_take(
    window: tauri::WebviewWindow,
    session_id: String,
) -> Result<Option<BrowserOpenRequest>, String> {
    if !trusted_window(&window) || !valid_space(&session_id) {
        return Err("이 창에서는 브라우저 요청을 받을 수 없습니다.".into());
    }
    let mut queue = requests().lock().map_err(|_| "브라우저 요청 상태를 확인하지 못했습니다.")?;
    Ok(claim(&mut queue, window.label(), &session_id))
}

/// Only the claiming window may resolve the request; an absent or expired request is never recreated.
#[tauri::command]
pub(crate) fn browser_open_finish(window: tauri::WebviewWindow, id: u64, success: bool) -> Result<(), String> {
    if !trusted_window(&window) {
        return Err("이 창에서는 브라우저 요청을 완료할 수 없습니다.".into());
    }
    let mut queue = requests().lock().map_err(|_| "브라우저 요청 상태를 확인하지 못했습니다.")?;
    finish(&mut queue, window.label(), id, success)
        .then_some(())
        .ok_or_else(|| "브라우저 요청이 만료됐습니다.".into())
}

fn enqueue(queue: &mut RequestQueue, pending: Pending) -> bool {
    if queue.len() >= MAX_REQUESTS {
        return false;
    }
    queue.push_back(pending);
    true
}

fn claim(queue: &mut RequestQueue, label: &str, session_id: &str) -> Option<BrowserOpenRequest> {
    if queue.iter().any(|request| request.target == label && request.claimed) {
        return None;
    }
    let request = queue.iter_mut().find(|request| {
        request.target == label && request.session_id == session_id && request.created.elapsed() < OPEN_TIMEOUT
    })?;
    request.claimed = true;
    Some(BrowserOpenRequest {id: request.id, url: request.url.clone()})
}

fn finish(queue: &mut RequestQueue, label: &str, id: u64, success: bool) -> bool {
    let index = queue.iter().position(|request| {
        request.id == id && request.claimed && request.target == label && request.created.elapsed() < OPEN_TIMEOUT
    });
    if let Some(request) = index.and_then(|index| queue.remove(index)) {
        let _ = request.reply.send(success);
        return true;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    const LEGACY: &str = "agentstoz-browser-hub";
    const LINKED: &str = "agentstoz-browser-hub--chrome-linked-1--0123456789abcdef0123456789abcdef";

    fn pending(id: u64, target: &str, session_id: &str) -> (Pending, mpsc::Receiver<bool>) {
        let (reply, rx) = mpsc::sync_channel(1);
        (Pending {
            id, target: target.into(), session_id: session_id.into(), url: "https://example.com/".into(),
            claimed: false, created: Instant::now(), reply,
        }, rx)
    }

    #[test]
    fn claims_in_order_only_for_the_addressed_window_and_space() {
        let mut queue = RequestQueue::new();
        let (first, first_reply) = pending(9, "main", LEGACY);
        let (second, second_reply) = pending(10, "main", LEGACY);
        let (linked, linked_reply) = pending(11, "main", LINKED);
        let other_window = crate::browser_window::LABEL;
        let (separate, separate_reply) = pending(12, other_window, LINKED);
        for request in [first, second, linked, separate] {
            assert!(enqueue(&mut queue, request));
        }
        assert!(claim(&mut queue, other_window, LEGACY).is_none());
        assert!(!finish(&mut queue, "main", 9, true));
        let request = claim(&mut queue, "main", LEGACY).unwrap();
        assert_eq!(request.id, 9);
        assert_eq!(request.url, "https://example.com/");
        assert!(claim(&mut queue, "main", LEGACY).is_none());
        assert!(claim(&mut queue, "main", LINKED).is_none());
        assert_eq!(claim(&mut queue, other_window, LINKED).unwrap().id, 12);
        assert!(!finish(&mut queue, other_window, 9, true));
        assert!(!finish(&mut queue, "main", 10, true));
        assert!(finish(&mut queue, "main", 9, true));
        assert!(finish(&mut queue, other_window, 12, true));
        assert!(first_reply.try_recv().unwrap());
        assert!(separate_reply.try_recv().unwrap());
        assert_eq!(claim(&mut queue, "main", LEGACY).unwrap().id, 10);
        assert!(finish(&mut queue, "main", 10, false));
        assert!(!second_reply.try_recv().unwrap());
        assert_eq!(claim(&mut queue, "main", LINKED).unwrap().id, 11);
        assert!(finish(&mut queue, "main", 11, true));
        assert!(linked_reply.try_recv().unwrap());
        assert!(queue.is_empty());
    }

    #[test]
    fn expired_request_cannot_be_claimed_or_finished() {
        let (mut expired, _reply) = pending(9, "main", LEGACY);
        expired.created = Instant::now() - OPEN_TIMEOUT;
        let mut queue = RequestQueue::from([expired]);
        assert!(claim(&mut queue, "main", LEGACY).is_none());
        queue[0].claimed = true;
        assert!(!finish(&mut queue, "main", 9, true));
    }

    #[test]
    fn bounds_all_waiting_and_claimed_requests() {
        let mut queue = RequestQueue::new();
        for id in 0..MAX_REQUESTS as u64 {
            assert!(enqueue(&mut queue, pending(id, "main", LEGACY).0));
        }
        assert_eq!(claim(&mut queue, "main", LEGACY).unwrap().id, 0);
        assert!(!enqueue(&mut queue, pending(99, "main", LEGACY).0));
        assert!(finish(&mut queue, "main", 0, true));
        assert!(enqueue(&mut queue, pending(99, "main", LEGACY).0));
    }

    #[test] fn admits_only_web_urls_and_known_windows(){
        assert!(valid_space(LEGACY));assert!(valid_space(LINKED));
        assert!(!valid_space("workroom-session"));assert!(!valid_space("agentstoz-browser-hub--invalid"));
        for url in ["https://example.com/a?x=1","http://localhost:3000/"]{assert!(valid_url(url));}
        for url in ["file:///etc/passwd","javascript:alert(1)","https://u:p@example.com/","https://example.com/\n"]{assert!(!valid_url(url));}
        assert!(window_allowed("main"));assert!(window_allowed(crate::browser_window::LABEL));assert!(!window_allowed("workroom"));
        let app=tauri::Url::parse("tauri://localhost/index.html?agentstoz-browser=1").unwrap();
        let app_root=tauri::Url::parse("tauri://localhost").unwrap();
        let remote=tauri::Url::parse("https://example.com/index.html").unwrap();
        assert!(trusted_page("main",&app));assert!(trusted_page(crate::browser_window::LABEL,&app));
        assert!(trusted_page("main",&app_root));
        assert!(!trusted_page("main",&remote));assert!(!trusted_page("workroom",&app));
    }
}
