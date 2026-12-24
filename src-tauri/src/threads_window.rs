//! The 「업무 스레드」 window (src/agentstozThreadsWindow.ts): the Workroom's 「커뮤니티 · 업무 스레드」 hub on its own. One
//! window, made here; opening it again shows it. It carries no parameter, so nothing in its address names a thread or a path.
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool,Ordering};
use tauri::Manager;

pub(crate) const LABEL:&str="agentstoz-threads";
const QUERY:&str="index.html?agentstoz-threads=1";
static OPEN:Mutex<()>=Mutex::new(());
static ALIVE:AtomicBool=AtomicBool::new(false);

/// The main window, a Workroom window, and the 「아젠투지 대화」 window (a room's OPS task links its 업무 스레드 here).
fn caller_allowed(label:&str)->bool {label=="main"||label==crate::rooms_window::LABEL||crate::workroom_popout::is_workroom_popout_label(label)}
fn on_threads_window_event(event:&tauri::WindowEvent) {
    if matches!(event,tauri::WindowEvent::Destroyed) {ALIVE.store(false,Ordering::SeqCst);}
}

#[tauri::command]
pub(crate) async fn open_agentstoz_threads_window(app:tauri::AppHandle,window:tauri::Window)->Result<(),String> {
    if !caller_allowed(window.label()) {return Err("이 창에서는 업무 스레드 창을 열 수 없습니다.".into());}
    let _guard=OPEN.lock().map_err(|_|"업무 스레드 창 상태를 확인하지 못했습니다.")?;
    if let Some(existing)=app.get_webview_window(LABEL) {
        if !ALIVE.load(Ordering::SeqCst) {return Err("업무 스레드 창을 닫는 중입니다. 잠시 뒤 다시 열어 주세요.".into());}
        existing.show().map_err(|e|e.to_string())?;let _=existing.unminimize();let _=existing.set_focus();
        return Ok(());
    }
    let mut builder=tauri::WebviewWindowBuilder::new(&app,LABEL,tauri::WebviewUrl::App(QUERY.into()))
        .title("업무 스레드").inner_size(1100.0,760.0).min_inner_size(560.0,460.0).resizable(true).focused(true);
    if let Some(monitor)=window.current_monitor().ok().flatten() {
        let area=monitor.work_area();let scale=monitor.scale_factor();
        let origin=area.position.to_logical::<f64>(scale);let size=area.size.to_logical::<f64>(scale);
        let (width,height)=(1100.0_f64.min(size.width-32.0).max(560.0),760.0_f64.min(size.height-64.0).max(460.0));
        builder=builder.inner_size(width,height).position(origin.x+((size.width-width)/2.0).max(16.0),origin.y+((size.height-height)/2.0).max(16.0));
    }
    let threads=builder.build().map_err(|e|format!("업무 스레드 창을 열지 못했습니다: {e}"))?;
    ALIVE.store(true,Ordering::SeqCst);
    threads.on_window_event(on_threads_window_event);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]fn the_address_is_the_one_the_web_route_accepts() {
        assert_eq!(QUERY,"index.html?agentstoz-threads=1");
        let web=include_str!("../../src/agentstozThreadsWindow.ts");
        assert!(web.contains("export const AGENTSTOZ_THREADS_QUERY='?agentstoz-threads=1';"));
        assert!(web.contains(&format!("export const AGENTSTOZ_THREADS_LABEL='{LABEL}';")));
    }
    #[test]fn opened_from_the_main_window_a_workroom_window_or_the_rooms_window_only() {
        for label in ["main","workroom-1","agentstoz-rooms"] {assert!(caller_allowed(label),"{label}");}
        for label in [LABEL,"agentstoz-bots","voice-dock",""] {assert!(!caller_allowed(label),"{label}");}
    }
}
