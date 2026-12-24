use serde_json::{json,Value};
#[path = "../../native/workroom-browser/src/personal_space.rs"]
mod personal_space;
pub(crate) use personal_space::{personal_space_profile,valid_personal_profile};

#[cfg(all(target_os = "macos", feature = "embedded-browser"))]
enum EngineState {
    Idle,
    Starting,
    Running(agentstoz_workroom_browser::Engine),
    Unavailable(String),
}

#[cfg(all(target_os = "macos", feature = "embedded-browser"))]
thread_local! {
    static ENGINE: std::cell::RefCell<EngineState> = const { std::cell::RefCell::new(EngineState::Idle) };
}

#[cfg(all(target_os = "macos", feature = "embedded-browser"))]
fn ensure_engine_ready_on_main_thread() -> Result<bool, String> {
    ENGINE.with(|slot| {
        {
            let mut state = slot.borrow_mut();
            match &*state {
                EngineState::Running(_) => return Ok(true),
                EngineState::Starting => return Ok(false),
                EngineState::Unavailable(error) => return Err(error.clone()),
                EngineState::Idle => {}
            }
            // Chromium may dispatch nested main-thread events while the system presents a Keychain prompt.
            *state = EngineState::Starting;
        }
        let initialized = super::legacy_app_data_dir()
            .and_then(|root| agentstoz_workroom_browser::initialize(&root.join("workroom-browser")));
        match initialized {
            Ok(engine) => {
                *slot.borrow_mut() = EngineState::Running(engine);
                Ok(true)
            }
            Err(error) => {
                *slot.borrow_mut() = EngineState::Unavailable(error.clone());
                Err(error)
            }
        }
    })
}

#[cfg(all(test, target_os = "macos", feature = "embedded-browser"))]
#[test]
fn nested_open_waits_for_the_engine_already_starting() {
    ENGINE.with(|slot| assert!(matches!(slot.replace(EngineState::Starting), EngineState::Idle)));
    let ready = ensure_engine_ready_on_main_thread();
    ENGINE.with(|slot| assert!(matches!(slot.replace(EngineState::Idle), EngineState::Starting)));
    assert_eq!(ready, Ok(false));
}

#[cfg(all(target_os = "macos", feature = "embedded-browser"))]
pub(crate) fn shutdown_engine() {
    ENGINE.with(|slot| {
        let state = slot.replace(EngineState::Idle);
        if let EngineState::Running(engine) = state {
            engine.shutdown();
        }
    });
}

pub(crate) fn browser_profile_scope(label: &str, session: &str, profile_key: Option<&str>) -> bool {
 let personal_window = label == "main" || label == super::browser_window::LABEL;
 if let Some(profile) = personal_space_profile(session) {
  return personal_window && profile_key.is_none_or(|key| key == profile);
 }
 let legacy = session == "agentstoz-browser-hub";
 (!legacy || personal_window)
   && !session.starts_with("agentstoz-browser-hub--")
   && (!profile_key.is_some_and(|key| key.starts_with("chrome-linked-") || key.starts_with("hub-profile-"))
       || legacy && profile_key.is_some_and(|key| key.starts_with("chrome-linked-")))
}

#[cfg(test)]
#[test]
fn chrome_linked_profile_stays_with_the_personal_browser() {
 assert!(browser_profile_scope("main", "agentstoz-browser-hub", Some("chrome-linked-1")));
 assert!(browser_profile_scope(super::browser_window::LABEL, "agentstoz-browser-hub", None));
 assert!(!browser_profile_scope("workroom-popout-test", "agentstoz-browser-hub", None));
 assert!(!browser_profile_scope("main", "workroom-test", Some("chrome-linked-1")));
 assert!(browser_profile_scope("workroom-popout-test", "workroom-test", Some("saved-workroom")));
 let space = "agentstoz-browser-hub--chrome-linked-1--0123456789abcdef0123456789abcdef";
 assert!(browser_profile_scope(super::browser_window::LABEL, space, Some("chrome-linked-1")));
 assert!(!browser_profile_scope("main", space, Some("chrome-linked-2")));
 assert!(!browser_profile_scope("workroom-popout-test", space, None));
 assert!(!browser_profile_scope("main", "agentstoz-browser-hub--invalid", None));
}

#[tauri::command]
pub async fn workroom_browser_native(app:tauri::AppHandle,window:tauri::WebviewWindow,session_id:String,operation:String,url:Option<String>,rect:Option<[f64;4]>,profile_key:Option<String>,tab:Option<String>)->Result<Value,String>{
 let page=window.url().map_err(|e|e.to_string())?;
 if !(window.label()=="main"||window.label()==super::browser_window::LABEL||super::workroom_popout::is_workroom_popout_label(window.label()))||!(page.scheme()=="tauri"||page.scheme()=="http"&&page.host_str()==Some("localhost")&&page.port()==Some(9000)) {return Err("Trusted local Workroom required.".into());}
 if !browser_profile_scope(window.label(), &session_id, profile_key.as_deref()) {
  return Err("Chrome-linked profiles are available in the personal AgentsToZ Browser.".into());
 }
 if operation=="open"&&personal_space_profile(&session_id).is_some_and(|profile|profile_key.as_deref()!=Some(profile)){
  return Err("This browser Space must open in its own profile.".into());
 }
 if operation=="availability"{return Ok(json!({"available":cfg!(all(target_os="macos",feature="embedded-browser"))}));}
 #[cfg(all(target_os="macos",feature="embedded-browser"))]{
  let (tx,rx)=std::sync::mpsc::sync_channel(1);
  app.run_on_main_thread(move || {
   let result = window.ns_window().map_err(|error| error.to_string()).and_then(|native| {
    if operation == "open" && !ensure_engine_ready_on_main_thread()? {
     return Ok(json!({"available":true,"preparing":true,"phase":"engine"}));
    }
    agentstoz_workroom_browser::action(native, window.label(), &session_id, &operation, url.as_deref(), rect, profile_key.as_deref(), tab.as_deref())
   });
   let _ = tx.send(result);
  }).map_err(|e|e.to_string())?;
  return tauri::async_runtime::spawn_blocking(move||rx.recv_timeout(std::time::Duration::from_secs(10)).map_err(|e|e.to_string())?).await.map_err(|e|e.to_string())?;
 }
 #[cfg(not(all(target_os="macos",feature="embedded-browser")))]{let _=(app,session_id,url,rect,profile_key,tab);Err("This app was built without embedded Chromium.".into())}
}

/// 「이 Mac의 이 프로필 로그인 데이터도 지우기」 (2026-12-12 review): asks the built-in browser to let go of a deleted profile before
/// its folder is removed (`agentstoz_workroom_browser::release_profile`). `released:false` means it could not confirm (a view of
/// that profile is still open or closing, or the engine is starting or failed to start): the screen then deletes nothing. An
/// engine that never started holds nothing. The personal browser's windows only; never the original default profile.
#[tauri::command]
pub async fn workroom_browser_release_profile(app:tauri::AppHandle,window:tauri::WebviewWindow,profile_key:String)->Result<Value,String>{
 let page=window.url().map_err(|e|e.to_string())?;
 if !(window.label()=="main"||window.label()==super::browser_window::LABEL)||!(page.scheme()=="tauri"||page.scheme()=="http"&&page.host_str()==Some("localhost")&&page.port()==Some(9000)) {return Err("Trusted local Workroom required.".into());}
 if !releasable_profile(&profile_key) {return Err("Invalid browser profile key.".into());}
 #[cfg(all(target_os="macos",feature="embedded-browser"))]{
  let (tx,rx)=std::sync::mpsc::sync_channel(1);
  app.run_on_main_thread(move || {
   let answer=ENGINE.with(|slot|match &*slot.borrow(){
    EngineState::Running(_)=>agentstoz_workroom_browser::release_profile(&profile_key),
    EngineState::Idle=>json!({"released":true,"views":0}),
    EngineState::Starting|EngineState::Unavailable(_)=>json!({"released":false,"reason":"engine"}),
   });
   let _=tx.send(answer);
  }).map_err(|e|e.to_string())?;
  return tauri::async_runtime::spawn_blocking(move||rx.recv_timeout(std::time::Duration::from_secs(10)).map_err(|e|e.to_string())).await.map_err(|e|e.to_string())?;
 }
 #[cfg(not(all(target_os="macos",feature="embedded-browser")))]{let _=app;Ok(json!({"released":true,"views":0}))}
}

/// A profile whose folder the person may delete: a personal profile, never the original default.
pub(crate) fn releasable_profile(key:&str)->bool{valid_personal_profile(key)&&key!="agentstoz-browser-hub"}

#[cfg(test)]
#[test]
fn only_a_deletable_personal_profile_is_released(){
 assert!(releasable_profile("hub-profile-0123456789abcdef0123456789abcdef"));
 assert!(releasable_profile("chrome-linked-2"));
 for key in ["agentstoz-browser-hub","hub-profile-xyz","workroom-test","*","",".."] {assert!(!releasable_profile(key),"{key}");}
}
