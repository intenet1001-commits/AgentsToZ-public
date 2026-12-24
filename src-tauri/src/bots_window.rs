//! The 아젠투지봇 대화 창 (docs/plans/agentstoz-bot-2026-11-07/PLAN.md §11.2). One window, made here; opening it again
//! shows it and switches to the asked bot. Its only hand-off to the main window is 「터미널 보기」 for a bot, which the
//! main window resolves through the host's own bot list (src/App.tsx) — this file never names a session or a path.
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool,Ordering};
use tauri::{Emitter,Manager};

pub(crate) const LABEL:&str="agentstoz-bots";
pub(crate) const BOT_EVENT:&str="agentstoz-bots:bot";
pub(crate) const ACTION_EVENT:&str="agentstoz-bots:action";
static OPEN:Mutex<()>=Mutex::new(());
static ALIVE:AtomicBool=AtomicBool::new(false);

/// `none`, or a bot id exactly as src/agentstozBotContract.ts makes it (`bot_` + 24 lowercase hex).
pub(crate) fn valid_bot(bot:&str)->bool {
    bot=="none"||bot.strip_prefix("bot_").is_some_and(|hex|hex.len()==24&&hex.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b)))
}
fn caller_allowed(label:&str)->bool {label=="main"||label==crate::voice_popout::LABEL}
fn bots_query(bot:&str)->String {format!("index.html?agentstoz-bots=1&bot={bot}")}
fn on_bots_window_event(event:&tauri::WindowEvent) {
    if matches!(event,tauri::WindowEvent::Destroyed) {ALIVE.store(false,Ordering::SeqCst);}
}

#[tauri::command]
pub(crate) async fn open_agentstoz_bots_window(app:tauri::AppHandle,window:tauri::Window,bot:String)->Result<(),String> {
    if !caller_allowed(window.label()) {return Err("이 창에서는 아젠투지봇 대화 창을 열 수 없습니다.".into());}
    if !valid_bot(&bot) {return Err("열 봇을 확인하세요.".into());}
    let _guard=OPEN.lock().map_err(|_|"아젠투지봇 대화 창 상태를 확인하지 못했습니다.")?;
    if let Some(existing)=app.get_webview_window(LABEL) {
        if !ALIVE.load(Ordering::SeqCst) {return Err("아젠투지봇 대화 창을 닫는 중입니다. 잠시 뒤 다시 열어 주세요.".into());}
        existing.show().map_err(|e|e.to_string())?;let _=existing.unminimize();let _=existing.set_focus();
        if bot!="none" {let _=existing.emit_to(LABEL,BOT_EVENT,bot);}
        return Ok(());
    }
    let mut builder=tauri::WebviewWindowBuilder::new(&app,LABEL,tauri::WebviewUrl::App(bots_query(&bot).into()))
        .title("아젠투지봇").inner_size(960.0,720.0).min_inner_size(520.0,420.0).resizable(true).focused(true);
    if let Some(monitor)=window.current_monitor().ok().flatten() {
        let area=monitor.work_area();let scale=monitor.scale_factor();
        let origin=area.position.to_logical::<f64>(scale);let size=area.size.to_logical::<f64>(scale);
        let (width,height)=(960.0_f64.min(size.width-32.0).max(520.0),720.0_f64.min(size.height-64.0).max(420.0));
        builder=builder.inner_size(width,height).position(origin.x+((size.width-width)/2.0).max(16.0),origin.y+((size.height-height)/2.0).max(16.0));
    }
    let bots=builder.build().map_err(|e|format!("아젠투지봇 대화 창을 열지 못했습니다: {e}"))?;
    ALIVE.store(true,Ordering::SeqCst);
    bots.on_window_event(on_bots_window_event);
    Ok(())
}

/** 「터미널 보기」 names one bot; 「봇 만들기·설정 열기」 and 「모든 자동화」 name none (src/agentstozBotsWindow.ts `parseAgentstozBotsAction`). */
fn action_allowed(kind:&str,bot:&str)->bool {
    match kind {"bot-terminal"=>bot!="none"&&valid_bot(bot),"bot-settings"=>bot=="none","automations"=>bot=="none",_=>false}
}

fn bot_action_caller(label:&str)->bool {
    label==LABEL||label==crate::rooms_window::LABEL
}

#[tauri::command]
pub(crate) fn agentstoz_bots_action(app:tauri::AppHandle,window:tauri::Window,kind:String,bot:String)->Result<(),String> {
    if !bot_action_caller(window.label()) {return Err("아젠투지봇 대화 화면에서만 사용할 수 있습니다.".into());}
    if !action_allowed(&kind,&bot) {return Err("이 창에서 할 수 없는 동작입니다.".into());}
    let main=app.get_webview_window("main").ok_or("본창을 찾지 못했습니다.")?;
    main.show().map_err(|e|e.to_string())?;let _=main.unminimize();let _=main.set_focus();
    app.emit_to("main",ACTION_EVENT,serde_json::json!({"kind":kind,"bot":bot})).map_err(|e|e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]fn bot_grammar_matches_the_shared_golden_table() {
        let golden:serde_json::Value=serde_json::from_str(include_str!("../../tests/fixtures/agentstoz-bots-window-golden.json")).unwrap();
        for case in golden["bots"].as_array().unwrap() {
            let bot=case["bot"].as_str().unwrap();
            assert_eq!(valid_bot(bot),case["valid"].as_bool().unwrap(),"{bot:?}");
            if valid_bot(bot) {assert_eq!(bots_query(bot),format!("index.html?agentstoz-bots=1&bot={bot}"));}
        }
    }
    #[test]fn the_window_hands_off_only_a_terminal_for_one_bot_or_the_settings() {
        assert!(action_allowed("bot-terminal","bot_0123456789abcdef01234567"));
        assert!(!action_allowed("bot-terminal","none"));
        assert!(action_allowed("bot-settings","none"));
        assert!(!action_allowed("bot-settings","bot_0123456789abcdef01234567"));
        assert!(action_allowed("automations","none"));
        assert!(!action_allowed("automations","bot_0123456789abcdef01234567"));
        assert!(!action_allowed("ops-workroom","none"));
    }
    #[test]fn only_the_two_bot_surfaces_can_handoff_to_main() {
        for label in [LABEL,crate::rooms_window::LABEL] {assert!(bot_action_caller(label),"{label}");}
        for label in ["main","voice-dock","workroom-1","agentstoz-rooms-2",""] {assert!(!bot_action_caller(label),"{label}");}
    }
    #[test]fn opened_from_main_or_the_voice_dock_only() {
        for label in ["main","voice-dock"] {assert!(caller_allowed(label),"{label}");}
        for label in ["workroom-1",LABEL,"agentstoz-rooms",""] {assert!(!caller_allowed(label),"{label}");}
    }
}
