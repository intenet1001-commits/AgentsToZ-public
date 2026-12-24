//! Keep a few closed human tabs in memory so Chromium can reopen their actual history. Entries are never persisted
//! or considered live DevTools targets. A missed or failed native restore still leaves the address in the UI history.
use super::*;
use std::collections::VecDeque;
use std::time::{Duration, Instant};

const MAX_RECENT: usize = 4;
const RETAIN_FOR: Duration = Duration::from_secs(300);
const LIFECYCLE_TIMEOUT: Duration = Duration::from_secs(2);
const FREEZE: i32 = 8;
const RESUME: i32 = 9;

#[derive(Clone, Copy)]
pub(super) enum State {
    Freezing(Instant),
    Frozen,
    Resuming(Instant),
    Awake(Instant),
    Failed,
}

struct Entry {
    ticket: String,
    key: String,
    view: View,
    expires: Instant,
    was_audio_muted: bool,
}

#[derive(Default)]
pub(super) struct Cache {
    entries: VecDeque<Entry>,
    next_ticket: u64,
}

impl Cache {
    pub(super) fn has_window(&self, label: &str) -> bool {
        self.entries.iter().any(|entry| entry.view.window == label)
    }

    pub(super) fn pump_delay(&self) -> Option<i64> {
        let pending = self.entries.iter().any(|entry| {
            matches!(
                entry.view.shared.lock().unwrap().recent_state,
                Some(State::Freezing(_) | State::Resuming(_))
            )
        });
        (!self.entries.is_empty()).then_some(if pending { 33 } else { 1000 })
    }
}

#[cfg(feature = "fixtures")]
pub(super) fn qa_audio_muted(runtime: &Runtime, label: &str, key: &str) -> Option<bool> {
    let entry = runtime
        .recent
        .entries
        .iter()
        .find(|entry| entry.key == key && entry.view.window == label)?;
    entry
        .view
        .browser
        .host()
        .map(|host| host.is_audio_muted() != 0)
}

pub(super) fn method_reply(shared: &Mutex<Shared>, id: i32, success: bool) -> bool {
    if !matches!(id, FREEZE | RESUME) {
        return false;
    }
    let mut state = shared.lock().unwrap();
    state.recent_state = match (id, state.recent_state, success) {
        (FREEZE, Some(State::Freezing(_)), true) => Some(State::Frozen),
        (RESUME, Some(State::Resuming(start)), true) => Some(State::Awake(start)),
        (FREEZE, Some(State::Freezing(_)), false) | (RESUME, Some(State::Resuming(_)), false) => {
            Some(State::Failed)
        }
        _ => state.recent_state,
    };
    true
}

fn set_lifecycle(view: &View, id: i32, state: &str) -> bool {
    let Some(host) = view.browser.host() else {
        return false;
    };
    // Use the root message with our reserved IDs. CEF's auto-assigning helper can choose a different ID after
    // an earlier DevTools command advanced its sequence, which would leave the lifecycle reply unmatched.
    let frame =
        json!({"id":id,"method":"Page.setWebLifecycleState","params":{"state":state}}).to_string();
    host.send_dev_tools_message(Some(frame.as_bytes())) != 0
}

fn shareable_address(address: &str) -> bool {
    address.len() <= 4096
        && url::Url::parse(address).is_ok_and(|url| {
            web_address(address) && url.username().is_empty() && url.password().is_none()
        })
}

fn has_web_history(browser: &Browser) -> bool {
    let Some(host) = browser.host() else {
        return false;
    };
    let history = Arc::new(Mutex::new(History::default()));
    let mut visitor = HistoryVisitor::new(history.clone());
    host.navigation_entries(Some(&mut visitor), 0);
    let history = history.lock().unwrap();
    history.current.is_some_and(|current| {
        history.urls.len() == history.total as usize
            && history
                .urls
                .iter()
                .any(|(index, url)| *index != current && shareable_address(url))
    })
}

pub(super) fn park(runtime: &mut Runtime, label: &str, key: &str) -> Option<Value> {
    let view = runtime.views.get(key)?;
    if view.window != label
        || agent_tab(key)
        || view.browser.is_loading() != 0
        || devtools_bridge::in_use(key)
    {
        return None;
    }
    let title = {
        let state = view.shared.lock().unwrap();
        if sleep_blocked(&state)
            || state.lease_locked
            || state.held_dialog.is_some()
            || state.ai_alert.is_some()
            || state.renderer_gone.is_some()
            || !state.approved_downloads.is_empty()
            || !state.saving.is_empty()
        {
            return None;
        }
        state.title.clone()
    };
    let address = CefString::from(&view.browser.main_frame()?.url()).to_string();
    if !shareable_address(&address) || !has_web_history(&view.browser) {
        return None;
    }
    let host = view.browser.host()?;
    let was_audio_muted = host.is_audio_muted() != 0;
    // Freeze suspends page tasks. Closing the tab also silences Chromium's audio output until a person reopens it.
    host.set_audio_muted(1);
    let now = Instant::now();
    {
        let mut state = view.shared.lock().unwrap();
        state.recent_state = Some(State::Freezing(now));
        state.human = false;
    }
    unsafe {
        atz_container_input(view.container, false);
        atz_container_hidden(view.container, true);
    }
    if !set_lifecycle(view, FREEZE, "frozen") {
        let mut state = view.shared.lock().unwrap();
        state.recent_state = None;
        state.human = true;
        return None; // The caller still performs the regular force-close.
    }
    let view = runtime.views.remove(key)?;
    if runtime.recent.entries.len() >= MAX_RECENT {
        discard(runtime, 0);
    }
    runtime.recent.next_ticket += 1;
    let ticket = format!("r{:x}", runtime.recent.next_ticket);
    let session = view.session.clone();
    runtime.recent.entries.push_back(Entry {
        ticket: ticket.clone(),
        key: key.to_owned(),
        view,
        expires: now + RETAIN_FOR,
        was_audio_muted,
    });
    unsafe {
        atz_schedule_pump(0);
    }
    Some(
        json!({"available":true,"sessionId":session,"tab":tab_name(key),"tabs":session_tabs(runtime,&session),
        "closed":true,"closedPage":{"url":address,"title":title,"recentTicket":ticket}}),
    )
}

pub(super) fn reopen(
    runtime: &mut Runtime,
    window: *mut c_void,
    label: &str,
    session: &str,
    profile: &str,
    ticket: &str,
) -> Result<Value, String> {
    collect_expired(runtime);
    let missing = || json!({"available":true,"restored":false});
    let Some(index) = runtime.recent.entries.iter().position(|entry| {
        entry.ticket == ticket
            && entry.view.window == label
            && entry.view.session == session
            && entry.view.profile_key == profile
    }) else {
        return Ok(missing());
    };
    let entry = &runtime.recent.entries[index];
    if window.is_null()
        || unsafe { atz_container_window(entry.view.container) } != window
        || runtime.views.contains_key(&entry.key)
    {
        return Ok(missing());
    }
    let siblings: Vec<&View> = runtime
        .views
        .values()
        .filter(|view| view.session == session && !view_done(view))
        .collect();
    if siblings.len() >= TABS_PER_WORKROOM {
        return Err("This Workroom already has 16 tabs.".into());
    }
    if siblings.iter().any(|view| view.window != label) {
        return Err("This browser belongs to another Workroom window.".into());
    }
    if siblings.iter().any(|view| view.profile_key != profile) {
        return Err("Close the current browser before restoring another profile.".into());
    }
    if tab_ownership::whole_locked(&session_facts(runtime, session)) {
        return Err("Take control before navigating.".into());
    }
    if runtime.views.values().any(|view| {
        view.profile_key == profile && {
            let state = view.shared.lock().unwrap();
            state.secret_protected && !state.closed
        }
    }) {
        return Err("Close the protected browser before opening another tab.".into());
    }
    let preparing = || json!({"available":true,"preparing":true,"phase":"profile"});
    let state = entry.view.shared.lock().unwrap().recent_state;
    match state {
        Some(State::Freezing(_) | State::Resuming(_)) => return Ok(preparing()),
        Some(State::Frozen) => {
            entry.view.shared.lock().unwrap().recent_state = Some(State::Resuming(Instant::now()));
            if set_lifecycle(&entry.view, RESUME, "active") {
                unsafe {
                    atz_schedule_pump(0);
                }
                return Ok(preparing());
            }
            discard(runtime, index);
            return Ok(missing());
        }
        Some(State::Awake(_)) => {}
        _ => return Ok(missing()),
    }
    let Some(host) = entry.view.browser.host() else {
        discard(runtime, index);
        return Ok(missing());
    };
    let Entry {
        key,
        view,
        was_audio_muted,
        ..
    } = runtime.recent.entries.remove(index).unwrap();
    {
        let mut state = view.shared.lock().unwrap();
        state.recent_state = None;
        state.human = true;
    }
    unsafe {
        atz_container_input(view.container, true);
    }
    runtime.views.insert(key.clone(), view);
    host.set_audio_muted(i32::from(was_audio_muted));
    let mut status = view_status(
        &runtime.views[&key],
        session,
        &key,
        session_tabs(runtime, session),
    );
    status["restored"] = Value::Bool(true);
    Ok(status)
}

fn discard(runtime: &mut Runtime, index: usize) {
    let Entry { key, view, .. } = runtime.recent.entries.remove(index).unwrap();
    {
        let mut state = view.shared.lock().unwrap();
        state.recent_state = None;
        state.closing = true;
    }
    if !view_done(&view) && view.browser.is_valid() != 0 {
        if let Some(host) = view.browser.host() {
            host.close_browser(1);
        }
    }
    let previous = runtime.views.insert(key, view);
    debug_assert!(
        previous.is_none(),
        "recent tabs reserve their original native key"
    );
    unsafe {
        atz_schedule_pump(0);
    }
}

fn discard_where(runtime: &mut Runtime, predicate: impl Fn(&Entry) -> bool) -> bool {
    let mut removed = false;
    for index in (0..runtime.recent.entries.len()).rev() {
        if predicate(&runtime.recent.entries[index]) {
            discard(runtime, index);
            removed = true;
        }
    }
    removed
}

pub(super) fn collect_expired(runtime: &mut Runtime) {
    let now = Instant::now();
    discard_where(runtime, |entry| {
        let state = entry.view.shared.lock().unwrap();
        state.closed
            || state.renderer_gone.is_some()
            || now >= entry.expires
            || match state.recent_state {
                Some(State::Freezing(start) | State::Resuming(start) | State::Awake(start)) => {
                    now.duration_since(start) >= LIFECYCLE_TIMEOUT
                }
                Some(State::Frozen) => false,
                Some(State::Failed) | None => true,
            }
    });
}

pub(super) fn make_space(runtime: &mut Runtime, key: &str) -> bool {
    if let Some(index) = runtime
        .recent
        .entries
        .iter()
        .position(|entry| entry.key == key)
    {
        discard(runtime, index);
        true
    } else if runtime.views.len() + runtime.recent.entries.len() >= EMBEDDED_TAB_LIMIT
        && !runtime.recent.entries.is_empty()
    {
        discard(runtime, 0);
        true
    } else {
        false
    }
}

pub(super) fn discard_session(runtime: &mut Runtime, label: &str, session: &str) -> bool {
    discard_where(runtime, |entry| {
        entry.view.window == label && entry.view.session == session
    })
}

pub(super) fn discard_profile(runtime: &mut Runtime, profile: &str) {
    discard_where(runtime, |entry| entry.view.profile_key == profile);
}

pub(super) fn drain(runtime: &mut Runtime) {
    for Entry { key, view, .. } in runtime.recent.entries.drain(..) {
        runtime.views.insert(key, view);
    }
}
