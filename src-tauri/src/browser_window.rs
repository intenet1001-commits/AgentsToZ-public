//! The 「브라우저」 window (src/agentstozBrowserWindow.ts): the sidebar's built-in browser on its own, for the person who
//! chose 「브라우저 열기: 별도 창」 (src/workroomBrowserPlacement.ts). One window, made here; opening it again shows it.
//! Its address carries no parameter. A native page stays in the window that made it, so closing this window while it
//! holds pages only hides it (lib.rs `run_return`), and the other windows say where the pages are instead of moving them.
//!
//! It also keeps the size and place of this window and of the Workroom windows opened in the browser view: the logical
//! outer position and inner size, in `browser-window.json` in app data, written off the UI thread after the window
//! stops moving. On open the saved rectangle is clamped into a monitor's work area (`place`).
use std::collections::{HashMap,VecDeque};
use std::path::{Path,PathBuf};
use std::sync::atomic::{AtomicBool,Ordering};
use std::sync::{mpsc,Mutex,OnceLock};
use std::time::Duration;
use tauri::{Emitter,Manager};

pub(crate) const LABEL:&str="agentstoz-browser";
const QUERY:&str="index.html?agentstoz-browser=1";
/// The main window switches its top-level tab (`terminal` or `browser`) when another window shows it.
pub(crate) const SHOW_TAB_EVENT:&str="agentstoz-main:show-tab";
/// The main window opens a Workroom session in its browser view (`{sessionId,targetId}`) when it holds that session's pages.
#[cfg_attr(not(all(target_os="macos",feature="embedded-browser")),allow(dead_code))]
const SHOW_SESSION_BROWSER_EVENT:&str="agentstoz-main:show-session-browser";
/// The sidebar browser's fixed native session (src/browserHub.ts BROWSER_HUB_SESSION).
#[cfg_attr(not(all(target_os="macos",feature="embedded-browser")),allow(dead_code))]
const HUB_SESSION:&str="agentstoz-browser-hub";
pub(crate) const HUB:&str="hub";
pub(crate) const WORKROOM:&str="workroom";
const FILE:&str="browser-window.json";
const MIN_SIZE:(f64,f64)=(560.0,460.0);
static OPEN:Mutex<()>=Mutex::new(());
static ALIVE:AtomicBool=AtomicBool::new(false);
const TERMINALS:&str="/api/agent-runtime/terminals";
const MAX_BROWSER_SESSIONS:usize=64;
static BROWSER_SESSIONS:Mutex<VecDeque<String>>=Mutex::new(VecDeque::new());

/// Only the main window opens it: its sidebar 「브라우저」 is the one entry.
fn caller_allowed(label:&str)->bool {label=="main"}
/// Browser operations and the subset of terminal operations belonging to this window.
pub(crate) fn allows_runtime(path:&str,method:&str)->bool {
    matches!((path,method),("/api/agent-runtime/workroom-browser","POST")|(TERMINALS,"POST")|("/api/agent-runtime/targets","GET"))
}

fn allows_browser_terminal(body:&serde_json::Value,sessions:&VecDeque<String>)->bool {
    match body.get("operation").and_then(serde_json::Value::as_str) {
        Some("start") => !body.get("bypassPermissions").and_then(serde_json::Value::as_bool).unwrap_or(false),
        Some("list") => true,
        Some("read"|"submission") => {
            body.get("sessionId").and_then(serde_json::Value::as_str)
                .is_some_and(|id|sessions.iter().any(|allowed|allowed==id))
                && body.pointer("/submission/launch").is_none()
        }
        _ => false,
    }
}

pub(crate) fn allows_runtime_body(path:&str,body:Option<&serde_json::Value>)->bool {
    path!=TERMINALS||BROWSER_SESSIONS.lock().is_ok_and(|sessions|body.is_some_and(|value|allows_browser_terminal(value,&sessions)))
}

fn scope_terminal_result(operation:&str,result:&mut serde_json::Value,sessions:&mut VecDeque<String>) {
    if !result.get("status").and_then(serde_json::Value::as_u64).is_some_and(|status|(200..300).contains(&status)) {return;}
    if operation=="start" {
        if let Some(id)=result.pointer("/body/session/id").and_then(serde_json::Value::as_str).filter(|id|session_id_ok(id)) {
            sessions.retain(|previous|previous!=id);
            if sessions.len()>=MAX_BROWSER_SESSIONS {sessions.pop_front();}
            sessions.push_back(id.to_owned());
        }
    } else if operation=="list" {
        if let Some(rows)=result.pointer_mut("/body/sessions").and_then(serde_json::Value::as_array_mut) {
            rows.retain(|row|row.get("id").and_then(serde_json::Value::as_str)
                .is_some_and(|id|sessions.iter().any(|allowed|allowed==id)));
        }
    }
}

/// Only confirmed starts admit an ID. All other local sessions are removed from the browser's list.
pub(crate) fn scope_runtime_result(path:&str,operation:Option<&str>,result:&mut serde_json::Value)->Result<(),String> {
    if path!=TERMINALS {return Ok(());}
    if let Some(operation @ ("start"|"list"))=operation {
        let mut sessions=BROWSER_SESSIONS.lock().map_err(|_|"브라우저 워크룸의 연결 상태를 확인하지 못했습니다.".to_owned())?;
        scope_terminal_result(operation,result,&mut sessions);
    }
    Ok(())
}
/// Who may bring the main window forward on a tab: this window and the Workroom windows.
fn may_show_main(label:&str)->bool {label==LABEL||crate::workroom_popout::is_workroom_popout_label(label)}
/// Who may ask where a session's browser pages are: every window that shows a built-in browser.
fn may_find_owner(label:&str)->bool {label=="main"||may_show_main(label)}
/// `portal`: 「북마크에서 보기」 after the browser added a page (src-tauri/src/portal_bookmark.rs).
fn main_tab(tab:&str)->bool {matches!(tab,"terminal"|"browser"|"portal")}
/// The same opaque ids a pop-out query carries (src/workroomPopout.ts).
fn session_id_ok(id:&str)->bool {(8..=160).contains(&id.len())&&id.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'_'||b==b'-')}

/// A window's logical outer position and inner size.
#[derive(Debug,Clone,Copy,PartialEq,serde::Serialize,serde::Deserialize)]
pub(crate) struct Rect {pub(crate) x:f64,pub(crate) y:f64,pub(crate) width:f64,pub(crate) height:f64}
/// A monitor's work area in logical pixels: left, top, width, height.
pub(crate) type Area=(f64,f64,f64,f64);
fn between(value:f64,low:f64,high:f64)->f64 {if high<low {low} else {value.clamp(low,high)}}
fn contains(area:&Area,x:f64,y:f64)->bool {x>=area.0&&x<area.0+area.2&&y>=area.1&&y<area.1+area.3}

/// Where a browser window opens. A saved rectangle goes back to the monitor under its centre (else `current`) and is
/// clamped into that work area; without one the window is min(1440, w-32) x min(960, h-64), centred. 16px stay free on
/// every side and 48px at the bottom for the OS frame, as Workroom pop-outs leave. None: no monitor is known.
pub(crate) fn place(saved:Option<Rect>,areas:&[Area],current:Option<Area>)->Option<Rect> {
    let area=saved.and_then(|s|areas.iter().copied().find(|a|contains(a,s.x+s.width/2.0,s.y+s.height/2.0))).or(current)?;
    let (left,top,available_width,available_height)=area;
    if !(available_width>32.0&&available_height>64.0) {return None;}
    let (max_width,max_height)=((available_width-32.0).floor(),(available_height-64.0).floor());
    let (width,height)=match saved {
        Some(s)=>(between(s.width.floor(),MIN_SIZE.0.min(max_width),max_width),between(s.height.floor(),MIN_SIZE.1.min(max_height),max_height)),
        None=>(1440.0_f64.min(max_width),960.0_f64.min(max_height)),
    };
    let (x,y)=saved.map(|s|(s.x,s.y)).unwrap_or((left+((available_width-width)/2.0).floor(),top+((available_height-height)/2.0).floor()));
    Some(Rect {width,height,x:between(x,left+16.0,left+available_width-width-16.0),y:between(y,top+16.0,top+available_height-height-48.0)})
}

/// One kind's rectangle from the saved file, only when every number is a sane, finite one.
pub(crate) fn parse_saved(text:&str,kind:&str)->Option<Rect> {
    let value:serde_json::Value=serde_json::from_str(text).ok()?;
    let rect:Rect=serde_json::from_value(value.get(kind)?.clone()).ok()?;
    let sane=|n:f64,low:f64,high:f64|n.is_finite()&&n>=low&&n<=high;
    (sane(rect.x,-100_000.0,100_000.0)&&sane(rect.y,-100_000.0,100_000.0)&&sane(rect.width,100.0,20_000.0)&&sane(rect.height,100.0,20_000.0)).then_some(rect)
}
/// The file with one kind replaced and the other kind kept.
pub(crate) fn merge_saved(text:Option<&str>,kind:&str,rect:Rect)->String {
    let mut out=serde_json::Map::new();
    for other in [HUB,WORKROOM] {if other!=kind {if let Some(saved)=text.and_then(|t|parse_saved(t,other)) {out.insert(other.into(),serde_json::json!(saved));}}}
    out.insert(kind.into(),serde_json::json!(rect));
    serde_json::Value::Object(out).to_string()
}
fn read_file(path:&Path)->Option<String> {
    let meta=std::fs::metadata(path).ok()?;
    if !meta.is_file()||meta.len()>4096 {return None;}
    std::fs::read_to_string(path).ok()
}
fn read_saved(dir:&Path,kind:&str)->Option<Rect> {read_file(&dir.join(FILE)).and_then(|text|parse_saved(&text,kind))}
fn write_saved(dir:&Path,changes:&HashMap<&'static str,Rect>) {
    let path=dir.join(FILE);let mut text=read_file(&path);
    for (kind,rect) in changes {text=Some(merge_saved(text.as_deref(),kind,*rect));}
    let Some(text)=text else {return};
    let temp=dir.join(format!("{FILE}.tmp"));
    if std::fs::write(&temp,text).is_ok() {let _=std::fs::rename(&temp,&path);}
}
/// A geometry change to write, or a request to write what is waiting now and say so (`flush_geometry`).
enum Saved {Change(PathBuf,&'static str,Rect),Flush(mpsc::SyncSender<()>)}
static SAVER:OnceLock<Mutex<mpsc::Sender<Saved>>>=OnceLock::new();
/// The writer: changes wait until the window has been still for 500ms, then go to disk together. A flush writes them at
/// once (the app is quitting: the thread would die in its wait and the last move would be lost).
fn write_changes(rx:mpsc::Receiver<Saved>) {
    while let Ok(first)=rx.recv() {
        let (mut dir,kind,rect)=match first {Saved::Change(dir,kind,rect)=>(dir,kind,rect),Saved::Flush(done)=>{let _=done.send(());continue;}};
        let mut changes=HashMap::from([(kind,rect)]);let mut flushed=None;let mut gone=false;
        loop {match rx.recv_timeout(Duration::from_millis(500)) {
            Ok(Saved::Change(next_dir,next_kind,next_rect))=>{dir=next_dir;changes.insert(next_kind,next_rect);},
            Ok(Saved::Flush(done))=>{flushed=Some(done);break;},
            Err(mpsc::RecvTimeoutError::Timeout)=>break,
            Err(mpsc::RecvTimeoutError::Disconnected)=>{gone=true;break;},
        }}
        write_saved(&dir,&changes);
        if let Some(done)=flushed {let _=done.send(());}
        if gone {return;}
    }
}
fn saver()->&'static Mutex<mpsc::Sender<Saved>> {
    SAVER.get_or_init(||{
        let (tx,rx)=mpsc::channel::<Saved>();
        let _=std::thread::Builder::new().name("browser-window-geometry".into()).spawn(move||write_changes(rx));
        Mutex::new(tx)
    })
}
/// Writes a size or place still waiting for its 500ms, before the app exits (lib.rs `RunEvent::Exit`). Waits up to 1s.
pub(crate) fn flush_geometry() {
    let Some(saver)=SAVER.get() else {return};
    let (done,wait)=mpsc::sync_channel(1);
    if saver.lock().ok().and_then(|tx|tx.send(Saved::Flush(done)).ok()).is_some() {let _=wait.recv_timeout(Duration::from_secs(1));}
}
fn current_rect(window:&tauri::WebviewWindow)->Option<Rect> {
    if window.is_minimized().unwrap_or(true)||window.is_fullscreen().unwrap_or(true)||!window.is_visible().unwrap_or(false) {return None;}
    let scale=window.scale_factor().ok()?;
    let position=window.outer_position().ok()?.to_logical::<f64>(scale);let size=window.inner_size().ok()?.to_logical::<f64>(scale);
    Some(Rect {x:position.x,y:position.y,width:size.width,height:size.height})
}
/// Remembers where this window is whenever it moves or changes size. The event only queues the rectangle.
pub(crate) fn remember_geometry(window:&tauri::WebviewWindow,kind:&'static str) {
    let Ok(dir)=crate::ensure_app_data_dir(window.app_handle()) else {return};
    let watched=window.clone();
    window.on_window_event(move|event|{
        if matches!(event,tauri::WindowEvent::Moved(_)|tauri::WindowEvent::Resized(_)) {
            if let Some(rect)=current_rect(&watched) {if let Ok(tx)=saver().lock() {let _=tx.send(Saved::Change(dir.clone(),kind,rect));}}
        }
    });
}
/// The saved (or default) rectangle for a new window of `kind`, on the opening window's monitor unless it was saved elsewhere.
pub(crate) fn placed_geometry(app:&tauri::AppHandle,opener:&tauri::Window,kind:&str)->Option<Rect> {
    let logical=|monitor:&tauri::Monitor|{let area=monitor.work_area();let scale=monitor.scale_factor();
        let position=area.position.to_logical::<f64>(scale);let size=area.size.to_logical::<f64>(scale);(position.x,position.y,size.width,size.height)};
    let saved=crate::ensure_app_data_dir(app).ok().and_then(|dir|read_saved(&dir,kind));
    let areas:Vec<Area>=app.available_monitors().unwrap_or_default().iter().map(logical).collect();
    let current=opener.current_monitor().ok().flatten().or_else(||opener.primary_monitor().ok().flatten()).map(|monitor|logical(&monitor));
    place(saved,&areas,current)
}
fn reveal(window:&tauri::WebviewWindow)->Result<(),String> {window.show().map_err(|e|e.to_string())?;let _=window.unminimize();let _=window.set_focus();Ok(())}

#[tauri::command]
pub(crate) async fn open_agentstoz_browser_window(app:tauri::AppHandle,window:tauri::Window,session_id:Option<String>)->Result<(),String> {
    if !caller_allowed(window.label()) {return Err("이 창에서는 브라우저 창을 열 수 없습니다.".into());}
    if session_id.as_deref().is_some_and(|id|id!=HUB_SESSION&&crate::workroom_browser::personal_space_profile(id).is_none()) {
        return Err("브라우저 프로필의 스페이스를 확인하지 못했습니다.".into());
    }
    let _guard=OPEN.lock().map_err(|_|"브라우저 창 상태를 확인하지 못했습니다.")?;
    if let Some(existing)=app.get_webview_window(LABEL) {
        if !ALIVE.load(Ordering::SeqCst) {return Err("브라우저 창을 닫는 중입니다. 잠시 뒤 다시 열어 주세요.".into());}
        reveal(&existing)?;
        if let Some(id)=session_id {
            let detail=serde_json::to_string(&id).map_err(|error|error.to_string())?;
            existing.eval(format!("window.dispatchEvent(new CustomEvent('agentstoz-browser:show-space-local',{{detail:{detail}}}))"))
                .map_err(|error|error.to_string())?;
        }
        return Ok(());
    }
    let mut builder=tauri::WebviewWindowBuilder::new(&app,LABEL,tauri::WebviewUrl::App(QUERY.into()))
        .title("브라우저").inner_size(1440.0,960.0).min_inner_size(MIN_SIZE.0,MIN_SIZE.1).resizable(true).focused(true);
    if let Some(rect)=placed_geometry(&app,&window,HUB) {builder=builder.inner_size(rect.width,rect.height).position(rect.x,rect.y);}
    let browser=builder.build().map_err(|e|format!("브라우저 창을 열지 못했습니다: {e}"))?;
    ALIVE.store(true,Ordering::SeqCst);
    browser.on_window_event(|event|{if matches!(event,tauri::WindowEvent::Destroyed) {ALIVE.store(false,Ordering::SeqCst);}});
    remember_geometry(&browser,HUB);
    Ok(())
}

/// 「워크룸에서 열기」 and 「앱 창에서 보기」: the main window comes forward on its Workroom or browser tab.
#[tauri::command]
pub(crate) async fn show_agentstoz_main(app:tauri::AppHandle,window:tauri::Window,tab:String)->Result<(),String> {
    if !may_show_main(window.label()) {return Err("이 창에서는 본창을 앞으로 가져올 수 없습니다.".into());}
    if !main_tab(&tab) {return Err("본창에서 열 화면을 확인하지 못했습니다.".into());}
    let main=app.get_webview_window("main").ok_or("본창을 찾지 못했습니다.")?;
    reveal(&main)?;
    app.emit_to("main",SHOW_TAB_EVENT,tab).map_err(|e|e.to_string())
}

/// 「그 창 보기」: shows the window that holds this session's browser pages, in that session's browser view, and returns its
/// label, or "" when none does. The main window opens the session (`target_id` names its project); a Workroom window that
/// shows the session switches to its browser view.
#[tauri::command]
pub(crate) async fn show_workroom_browser_owner(app:tauri::AppHandle,window:tauri::Window,session_id:String,target_id:Option<String>)->Result<String,String> {
    if !may_find_owner(window.label()) {return Err("이 창에서는 브라우저 창을 찾을 수 없습니다.".into());}
    if !session_id_ok(&session_id)||target_id.as_deref().is_some_and(|target|!session_id_ok(target)) {return Err("Invalid Workroom session.".into());}
    #[cfg(all(target_os="macos",feature="embedded-browser"))]{
        let (tx,rx)=mpsc::sync_channel(1);let id=session_id.clone();
        app.run_on_main_thread(move||{let _=tx.send(agentstoz_workroom_browser::session_window(&id));}).map_err(|e|e.to_string())?;
        let owner=tauri::async_runtime::spawn_blocking(move||rx.recv_timeout(Duration::from_secs(10))).await.map_err(|e|e.to_string())?.map_err(|e|e.to_string())?;
        let Some(owner)=owner else {return Ok(String::new())};
        let shown=app.get_webview_window(&owner).ok_or("브라우저가 열린 창을 찾지 못했습니다.")?;
        reveal(&shown)?;
        let personal=session_id==HUB_SESSION||crate::workroom_browser::personal_space_profile(&session_id).is_some();
        if personal {
            if owner=="main" {let _=app.emit_to("main",SHOW_TAB_EVENT,"browser");}
            let _=app.emit_to(owner.as_str(),"agentstoz-browser:show-space",&session_id);
        } else if owner=="main" {
            let _=app.emit_to("main",SHOW_TAB_EVENT,"terminal");
            if let Some(target)=target_id {let _=app.emit_to("main",SHOW_SESSION_BROWSER_EVENT,serde_json::json!({"sessionId":session_id,"targetId":target}));}
        } else if crate::workroom_popout::is_workroom_popout_label(&owner) {let _=shown.eval(crate::workroom_popout::browser_view_script(&session_id));}
        return Ok(owner);
    }
    #[cfg(not(all(target_os="macos",feature="embedded-browser")))]{let _=(app,session_id,target_id);Err("This app was built without embedded Chromium.".into())}
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]fn the_address_is_the_one_the_web_route_accepts() {
        assert_eq!(QUERY,"index.html?agentstoz-browser=1");
        let web=include_str!("../../src/agentstozBrowserWindow.ts");
        assert!(web.contains("export const AGENTSTOZ_BROWSER_QUERY='?agentstoz-browser=1';"));
        assert!(web.contains(&format!("export const AGENTSTOZ_BROWSER_LABEL='{LABEL}';")));
        assert!(web.contains(&format!("export const AGENTSTOZ_MAIN_SHOW_TAB_EVENT='{SHOW_TAB_EVENT}';")));
        assert!(web.contains(&format!("export const AGENTSTOZ_MAIN_SHOW_SESSION_BROWSER_EVENT='{SHOW_SESSION_BROWSER_EVENT}';")));
        assert!(include_str!("../../src/browserHub.ts").contains(&format!("export const BROWSER_HUB_SESSION='{HUB_SESSION}';")));
    }
    #[test]fn only_the_main_window_opens_it() {
        assert!(caller_allowed("main"));
        for label in [LABEL,"workroom-1","agentstoz-threads","voice-dock",""] {assert!(!caller_allowed(label),"{label}");}
    }
    #[test]fn main_comes_forward_only_from_this_window_or_a_workroom_window_and_only_on_its_tabs() {
        for label in [LABEL,"workroom-1","workroom-42"] {assert!(may_show_main(label),"{label}");}
        for label in ["main","agentstoz-threads","agentstoz-bots","voice-dock","workroom-0",""] {assert!(!may_show_main(label),"{label}");}
        for label in ["main",LABEL,"workroom-3"] {assert!(may_find_owner(label),"{label}");}
        for label in ["agentstoz-rooms","voice-dock",""] {assert!(!may_find_owner(label),"{label}");}
        assert!(main_tab("terminal")&&main_tab("browser")&&main_tab("portal"));
        for tab in ["ports","memory","","browser "] {assert!(!main_tab(tab),"{tab:?}");}
        assert!(session_id_ok(HUB_SESSION)&&session_id_ok("fixture-session-alpha"));
        for id in ["short","../etc/passwd","a b c d e f","x".repeat(161).as_str()] {assert!(!session_id_ok(id),"{id}");}
    }
    #[test]fn the_page_reaches_only_its_browser_a_workroom_start_and_the_project_list() {
        assert!(allows_runtime("/api/agent-runtime/workroom-browser","POST"));
        assert!(allows_runtime("/api/agent-runtime/terminals","POST"));
        assert!(allows_runtime("/api/agent-runtime/targets","GET"));
        for (path,method) in [("/api/agent-runtime/targets","POST"),("/api/agent-runtime/targets?productUses=1","GET"),("/api/agent-runtime/remote-teams","POST"),("/api/agent-runtime/voice","POST"),("/api/agent-runtime/tasks","GET"),("/api/agent-runtime/workroom-browser","GET")] {
            assert!(!allows_runtime(path,method),"{method} {path}");
        }
        // The app's runtime proxy applies exactly this list to this window, and nothing more.
        assert!(crate::agent_runtime_surface_allows(LABEL,"/api/agent-runtime/workroom-browser","POST"));
        for path in ["/api/agent-runtime/remote-teams","/api/agent-runtime/voice","/api/agent-runtime/memory-save-recovery"] {assert!(!crate::agent_runtime_surface_allows(LABEL,path,"POST"),"{path}");}
        // Terminal reads and submissions require an exact ID admitted by this browser's own start.
        let terminals="/api/agent-runtime/terminals";
        assert!(allows_runtime_body(terminals,Some(&serde_json::json!({"operation":"start","targetId":"fixture-project-alpha"}))));
        assert!(!allows_runtime_body(terminals,Some(&serde_json::json!({"operation":"start","bypassPermissions":true}))));
        for operation in ["input","submission","read","close","resize","accounts","select-account","Start",""] {
            assert!(!allows_runtime_body(terminals,Some(&serde_json::json!({"operation":operation,"sessionId":"fixture-session-ops"}))),"{operation}");
        }
        for body in [None,Some(serde_json::json!({})),Some(serde_json::json!({"operation":1})),Some(serde_json::json!(["start"]))] {assert!(!allows_runtime_body(terminals,body.as_ref()),"{body:?}");}
        assert!(allows_runtime_body("/api/agent-runtime/workroom-browser",Some(&serde_json::json!({"operation":"status"}))));
        assert!(include_str!("lib.rs").contains("window.label()==browser_window::LABEL&&!browser_window::allows_runtime_body(&path,body.as_ref())"));
    }
    #[test]fn terminal_scope_contains_only_confirmed_browser_starts() {
        use serde_json::json;
        let mut sessions=VecDeque::new();
        let started="terminal-browser-started";
        let other="terminal-unrelated-ops";
        scope_terminal_result("start",&mut json!({"status":409,"body":{"session":{"id":other}}}),&mut sessions);
        scope_terminal_result("start",&mut json!({"status":200,"body":{"session":{"id":started}}}),&mut sessions);
        for operation in ["read","submission"] {
            assert!(allows_browser_terminal(&json!({"operation":operation,"sessionId":started}),&sessions));
            assert!(!allows_browser_terminal(&json!({"operation":operation,"sessionId":other}),&sessions));
            assert!(!allows_browser_terminal(&json!({"operation":operation}),&sessions));
        }
        assert!(!allows_browser_terminal(&json!({"operation":"submission","sessionId":started,"submission":{"launch":{}}}),&sessions));
        let mut list=json!({"status":200,"body":{"sessions":[{"id":other},{"id":started}]}});
        scope_terminal_result("list",&mut list,&mut sessions);
        assert_eq!(list["body"]["sessions"],json!([{"id":started}]));
    }
    #[test]fn its_capability_grants_nothing_and_no_capability_creates_windows() {
        let own:serde_json::Value=serde_json::from_str(include_str!("../capabilities/agentstoz-browser.json")).unwrap();
        assert_eq!(own["windows"],serde_json::json!([LABEL]));
        assert_eq!(own["permissions"],serde_json::json!([]));
        for other in [include_str!("../capabilities/default.json"),include_str!("../capabilities/workroom-popout.json"),include_str!("../capabilities/agentstoz-threads.json")] {
            assert!(!other.contains(LABEL),"{other}");assert!(!other.contains("set-size")&&!other.contains("create-webview"),"{other}");
        }
    }
    #[test]fn the_window_and_its_commands_are_wired_into_the_app() {
        let lib=include_str!("lib.rs");
        for command in ["browser_window::open_agentstoz_browser_window","browser_window::show_agentstoz_main","browser_window::show_workroom_browser_owner"] {assert!(lib.contains(command),"{command}");}
        assert!(lib.contains("label==browser_window::LABEL")&&lib.contains("window_has_browsers(label)"));
        let browser=include_str!("workroom_browser.rs");assert!(browser.contains("super::browser_window::LABEL"));
    }
    #[test]fn a_saved_rectangle_is_clamped_into_its_monitor_and_a_new_window_is_centred() {
        // (saved, monitors, current, expected): logical pixels; monitors may sit left of or above the primary screen.
        let r=|x:f64,y:f64,width:f64,height:f64|Rect {x,y,width,height};
        let laptop:Area=(0.0,25.0,1512.0,957.0);let big:Area=(0.0,25.0,2560.0,1415.0);let left:Area=(-1920.0,0.0,1920.0,1080.0);
        let cases:[(Option<Rect>,&[Area],Option<Area>,Option<Rect>);9]=[
            // No saved place: min(1440, w-32) x min(960, h-64), centred.
            (None,&[laptop],Some(laptop),Some(r(36.0,41.0,1440.0,893.0))),
            (None,&[big],Some(big),Some(r(560.0,252.0,1440.0,960.0))),
            // Saved inside the work area: kept as it was.
            (Some(r(100.0,80.0,1200.0,800.0)),&[big],Some(big),Some(r(100.0,80.0,1200.0,800.0))),
            // Saved bigger than the laptop: shrunk to the area, then pulled inside its margins.
            (Some(r(-40.0,0.0,2400.0,1400.0)),&[laptop],Some(laptop),Some(r(16.0,41.0,1480.0,893.0))),
            // Saved half off the right edge: moved back in.
            (Some(r(1300.0,100.0,800.0,600.0)),&[laptop],Some(laptop),Some(r(696.0,100.0,800.0,600.0))),
            // Saved on a monitor left of the primary one, and that monitor is still there: it opens there.
            (Some(r(-1800.0,100.0,1200.0,800.0)),&[laptop,left],Some(laptop),Some(r(-1800.0,100.0,1200.0,800.0))),
            // That monitor is gone: the opening window's monitor takes it.
            (Some(r(-1800.0,100.0,1200.0,800.0)),&[laptop],Some(laptop),Some(r(16.0,100.0,1200.0,800.0))),
            // Too small a saved size grows to the minimum.
            (Some(r(200.0,200.0,120.0,110.0)),&[big],Some(big),Some(r(200.0,200.0,560.0,460.0))),
            // A tiny screen: never bigger than the area, never outside its top-left margin.
            (Some(r(0.0,0.0,900.0,700.0)),&[(0.0,0.0,500.0,400.0)],Some((0.0,0.0,500.0,400.0)),Some(r(16.0,16.0,468.0,336.0))),
        ];
        for (saved,areas,current,expected) in cases {assert_eq!(place(saved,areas,current),expected,"{saved:?} on {areas:?}");}
        assert_eq!(place(None,&[],None),None);
        assert_eq!(place(Some(r(0.0,0.0,800.0,600.0)),&[],None),None);
        assert_eq!(place(None,&[(0.0,0.0,30.0,30.0)],Some((0.0,0.0,30.0,30.0))),None);
    }
    #[test]fn a_flush_writes_the_waiting_change_at_once_and_a_quiet_writer_answers_too() {
        let dir=std::env::temp_dir().join(format!("agentstoz-browser-geometry-{}",std::process::id()));let _=std::fs::remove_dir_all(&dir);std::fs::create_dir_all(&dir).unwrap();
        let (tx,rx)=mpsc::channel::<Saved>();let writer=std::thread::spawn(move||write_changes(rx));
        let hub=Rect {x:10.0,y:20.0,width:1200.0,height:800.0};
        // Nothing waiting: the flush is answered at once.
        let (done,wait)=mpsc::sync_channel(1);tx.send(Saved::Flush(done)).unwrap();wait.recv_timeout(Duration::from_secs(1)).unwrap();
        let started=std::time::Instant::now();
        tx.send(Saved::Change(dir.clone(),HUB,hub)).unwrap();
        let (done,wait)=mpsc::sync_channel(1);tx.send(Saved::Flush(done)).unwrap();wait.recv_timeout(Duration::from_secs(1)).unwrap();
        assert!(started.elapsed()<Duration::from_millis(400),"the flush did not wait for the quiet period");
        assert_eq!(read_saved(&dir,HUB),Some(hub));
        // The app going away (the sender dropped) still writes a waiting change.
        let moved=Rect {x:30.0,..hub};tx.send(Saved::Change(dir.clone(),HUB,moved)).unwrap();drop(tx);writer.join().unwrap();
        assert_eq!(read_saved(&dir,HUB),Some(moved));
        let _=std::fs::remove_dir_all(&dir);
        assert!(include_str!("lib.rs").contains("browser_window::flush_geometry();"));
    }
    #[test]fn the_saved_file_keeps_each_kind_and_refuses_odd_numbers() {
        let hub=Rect {x:10.0,y:20.0,width:1200.0,height:800.0};let workroom=Rect {x:-500.0,y:40.0,width:900.0,height:700.0};
        let one=merge_saved(None,HUB,hub);
        assert_eq!(parse_saved(&one,HUB),Some(hub));assert_eq!(parse_saved(&one,WORKROOM),None);
        let both=merge_saved(Some(&one),WORKROOM,workroom);
        assert_eq!((parse_saved(&both,HUB),parse_saved(&both,WORKROOM)),(Some(hub),Some(workroom)));
        let moved=Rect {x:30.0,..hub};assert_eq!(parse_saved(&merge_saved(Some(&both),HUB,moved),WORKROOM),Some(workroom));
        for odd in [r#"{"hub":{"x":0,"y":0,"width":50,"height":800}}"#,r#"{"hub":{"x":1e9,"y":0,"width":800,"height":800}}"#,r#"{"hub":{"x":0,"y":0,"width":800}}"#,r#"{"hub":"wide"}"#,"not json",""] {
            assert_eq!(parse_saved(odd,HUB),None,"{odd}");
        }
        assert_eq!(parse_saved(&merge_saved(Some("not json"),HUB,hub),HUB),Some(hub));
    }
}
