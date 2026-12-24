//! The 「아젠투지 대화」 window (2026-11-07): one window with 전체방, this device and one room per community device.
//!
//! One instance. Opening it again shows it and switches its room instead of stacking windows. The page reads the community
//! through the same commands the main window uses (`agent_dialogue_control_request`, `agent_dialogue_management_request`);
//! this module adds only the window itself and hand-offs to Workroom screens, which the main window validates.
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool,Ordering};
use tauri::{Emitter,Manager};

pub(crate) const LABEL:&str="agentstoz-rooms";
/// Sent to the open window when someone opens it again for another room.
pub(crate) const ROOM_EVENT:&str="agentstoz-rooms:room";
/// Sent to the main window: a hand-off it performs itself.
pub(crate) const ACTION_EVENT:&str="agentstoz-rooms:action";
static OPEN:Mutex<()>=Mutex::new(());
/// Cleared in the Destroyed handler, so a reopen never targets a dying window.
static ALIVE:AtomicBool=AtomicBool::new(false);

fn device_id(value:&str)->bool {
    (1..=128).contains(&value.len())&&value.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'_'||b==b'-')
}
/// The `room` the window may be opened at. Same grammar as `parseRoomKey` (src/agentstozRooms.ts); the shared golden
/// table (tests/fixtures/agentstoz-rooms-window-golden.json) keeps the two equal. A caller that sends anything else is
/// refused rather than quietly sent to 전체방.
pub(crate) fn valid_room(room:&str)->bool {
    matches!(room,"all"|"self"|"ceo")||bot_room(room)||room.strip_prefix("device:").is_some_and(device_id)
}
fn bot_room(room:&str)->bool {
    matches!(room,"bots"|"bot-create")||room.starts_with("bot_")&&crate::bots_window::valid_bot(room)
}
/// The main window and 「아젠투지 호출」 offer the rooms entry. A Workroom pop-out can open a bot from its receipt.
fn caller_allowed(label:&str)->bool {label=="main"||label==crate::voice_popout::LABEL}
fn may_open_room(label:&str,room:&str)->bool {
    caller_allowed(label)||bot_room(room)&&crate::workroom_popout::is_workroom_popout_label(label)
}
fn rooms_query(room:&str)->String {format!("index.html?agentstoz-rooms=1&room={room}")}
fn on_rooms_window_event(event:&tauri::WindowEvent) {
    if matches!(event,tauri::WindowEvent::Destroyed) {ALIVE.store(false,Ordering::SeqCst);}
}

#[tauri::command]
pub(crate) async fn open_agentstoz_rooms_window(app:tauri::AppHandle,window:tauri::Window,room:String)->Result<(),String> {
    if !may_open_room(window.label(),&room) {return Err("이 창에서는 「아젠투지 대화」를 열 수 없습니다.".into());}
    if !valid_room(&room) {return Err("열 방을 확인하세요.".into());}
    let _guard=OPEN.lock().map_err(|_|"「아젠투지 대화」 창 상태를 확인하지 못했습니다.")?;
    if let Some(existing)=app.get_webview_window(LABEL) {
        if !ALIVE.load(Ordering::SeqCst) {return Err("「아젠투지 대화」 창을 닫는 중입니다. 잠시 뒤 다시 열어 주세요.".into());}
        existing.show().map_err(|e|e.to_string())?;let _=existing.unminimize();let _=existing.set_focus();
        let _=existing.emit_to(LABEL,ROOM_EVENT,room);
        return Ok(());
    }
    let mut builder=tauri::WebviewWindowBuilder::new(&app,LABEL,tauri::WebviewUrl::App(rooms_query(&room).into()))
        .title("아젠투지 대화").inner_size(980.0,720.0).min_inner_size(560.0,420.0).resizable(true).focused(true);
    if let Some(monitor)=window.current_monitor().ok().flatten() {
        let area=monitor.work_area();let scale=monitor.scale_factor();
        let origin=area.position.to_logical::<f64>(scale);let size=area.size.to_logical::<f64>(scale);
        let (width,height)=(980.0_f64.min(size.width-32.0).max(560.0),720.0_f64.min(size.height-64.0).max(420.0));
        builder=builder.inner_size(width,height).position(origin.x+((size.width-width)/2.0).max(16.0),origin.y+((size.height-height)/2.0).max(16.0));
    }
    let rooms=builder.build().map_err(|e|format!("「아젠투지 대화」 창을 열지 못했습니다: {e}"))?;
    ALIVE.store(true,Ordering::SeqCst);
    rooms.on_window_event(on_rooms_window_event);
    Ok(())
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
pub(crate) struct ThreadWorkroomAction {
    target_id:String,
    thread_id:String,
    session_id:String,
    #[serde(skip_serializing_if="Option::is_none")]
    participant_target_id:Option<String>,
}

fn thread_id(value:&str)->bool {(8..=128).contains(&value.len())&&device_id(value)}

/// Only navigation IDs cross windows. A thread's current state and access are checked by main before it opens.
fn action_payload(kind:&str,key:Option<&str>,thread:Option<&ThreadWorkroomAction>)->Option<serde_json::Value> {
    match kind {
        "device-workroom" if key.is_some_and(device_id)&&thread.is_none()=>Some(serde_json::json!({"kind":kind,"key":key})),
        "ops-workroom" if key.is_none()&&thread.is_none()=>Some(serde_json::json!({"kind":kind})),
        "thread-workroom" if key.is_some_and(device_id)=>{
            let thread=thread?;
            if !thread_id(&thread.target_id)||!thread_id(&thread.thread_id)||!thread_id(&thread.session_id)
                ||thread.participant_target_id.as_deref().is_some_and(|id|!thread_id(id)) {return None;}
            let mut payload=serde_json::to_value(thread).ok()?;
            payload["kind"]=serde_json::json!(kind);
            payload["key"]=serde_json::json!(key);
            Some(payload)
        },
        _=>None,
    }
}
#[tauri::command]
pub(crate) fn agentstoz_rooms_action(app:tauri::AppHandle,window:tauri::Window,kind:String,key:Option<String>,thread:Option<ThreadWorkroomAction>)->Result<(),String> {
    if window.label()!=LABEL {return Err("「아젠투지 대화」 창에서만 사용할 수 있습니다.".into());}
    let payload=action_payload(&kind,key.as_deref(),thread.as_ref()).ok_or("이 창에서 할 수 없는 동작입니다.")?;
    let main=app.get_webview_window("main").ok_or("본창을 찾지 못했습니다.")?;
    main.show().map_err(|e|e.to_string())?;let _=main.unminimize();let _=main.set_focus();
    app.emit_to("main",ACTION_EVENT,payload).map_err(|e|e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn golden()->serde_json::Value {
        serde_json::from_str(include_str!("../../tests/fixtures/agentstoz-rooms-window-golden.json")).unwrap()
    }
    #[test]fn room_grammar_matches_the_shared_golden_table() {
        for case in golden()["rooms"].as_array().unwrap() {
            let room=case["room"].as_str().unwrap();
            assert_eq!(valid_room(room),case["valid"].as_bool().unwrap(),"{room:?}");
            if valid_room(room) {assert_eq!(rooms_query(room),format!("index.html?agentstoz-rooms=1&room={room}"));}
        }
    }
    #[test]fn opened_from_main_or_the_voice_dock_only() {
        for label in ["main","voice-dock"] {assert!(caller_allowed(label),"{label}");}
        for label in ["workroom-1","voice-dock-2",LABEL,"agentstoz-rooms-2",""] {assert!(!caller_allowed(label),"{label}");}
    }
    #[test]fn workroom_receipts_can_open_only_the_bot_surfaces() {
        assert!(may_open_room("workroom-1","bot_0123456789abcdef01234567"));
        assert!(!may_open_room("workroom-1","all"));
        assert!(!may_open_room("workroom-1","device:abcd"));
        assert!(!may_open_room("workroom-0","bots"));
        assert!(!may_open_room(LABEL,"bots"));
    }
    #[test]fn hand_offs_open_workroom_screens_only() {
        assert!(action_payload("device-workroom",Some("30000000-0000-4000-8000-000000000001"),None).is_some());
        assert!(action_payload("device-workroom",None,None).is_none());
        assert!(action_payload("device-workroom",Some("../x"),None).is_none());
        assert!(action_payload("device-workroom",Some(&"a".repeat(129)),None).is_none());
        assert!(action_payload("ops-workroom",None,None).is_some());
        assert!(action_payload("ops-workroom",Some("x"),None).is_none());
        for kind in ["ask-all","submit","helpdesk","shell","device","ops",""] {assert!(action_payload(kind,None,None).is_none(),"{kind}");assert!(action_payload(kind,Some("x"),None).is_none(),"{kind}");}
    }
    #[test]fn thread_hand_off_checks_each_id_and_refuses_extra_fields() {
        let mut thread:ThreadWorkroomAction=serde_json::from_value(serde_json::json!({
            "targetId":"target_abc","threadId":"thread_abc","sessionId":"session_abc"
        })).unwrap();
        assert_eq!(action_payload("thread-workroom",Some("endpoint"),Some(&thread)),Some(serde_json::json!({
            "kind":"thread-workroom","key":"endpoint","targetId":"target_abc","threadId":"thread_abc","sessionId":"session_abc"
        })));
        assert!(action_payload("device-workroom",Some("endpoint"),Some(&thread)).is_none());
        assert!(action_payload("thread-workroom",Some("endpoint"),None).is_none());
        thread.participant_target_id=Some("project_two".into());
        assert_eq!(action_payload("thread-workroom",Some("endpoint"),Some(&thread)).unwrap()["participantTargetId"],"project_two");
        thread.participant_target_id=Some("../project".into());
        assert!(action_payload("thread-workroom",Some("endpoint"),Some(&thread)).is_none());
        assert!(serde_json::from_value::<ThreadWorkroomAction>(serde_json::json!({
            "targetId":"target_abc","threadId":"thread_abc","sessionId":"session_abc","command":"anything"
        })).is_err());
    }
    #[test]fn the_window_gets_events_and_nothing_more() {
        let cap:serde_json::Value=serde_json::from_str(include_str!("../capabilities/agentstoz-rooms.json")).unwrap();
        assert_eq!(cap["windows"],serde_json::json!([LABEL]));
        assert_eq!(cap["permissions"],serde_json::json!(["core:event:allow-listen","core:event:allow-unlisten"]));
        // The runtime proxy stays closed to it: it reads the community through the control and management commands only.
        assert!(!crate::voice_popout::allows_runtime(LABEL,"/api/agent-runtime/voice","POST"));
        assert!(!crate::voice_popout::allows_runtime(LABEL,"/api/agent-runtime/terminals","POST"));
    }
    #[test]fn destroying_marks_the_window_gone() {
        ALIVE.store(true,Ordering::SeqCst);
        on_rooms_window_event(&tauri::WindowEvent::Focused(false));assert!(ALIVE.load(Ordering::SeqCst));
        on_rooms_window_event(&tauri::WindowEvent::Destroyed);assert!(!ALIVE.load(Ordering::SeqCst));
        assert_eq!((ROOM_EVENT,ACTION_EVENT),("agentstoz-rooms:room","agentstoz-rooms:action"));
    }
}
