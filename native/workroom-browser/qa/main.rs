use serde_json::{json,Value};
use std::io::{Read,Write};
use tauri::Manager;
// This fixture opens only `main`. Supply the production window names used by
// the shared command without bringing in the production window lifecycle.
mod browser_window {
    pub const LABEL: &str = "agentstoz-browser";
}
mod workroom_popout{pub fn is_workroom_popout_label(_: &str)->bool{false}}
#[path="../../../src-tauri/src/workroom_browser.rs"] mod workroom_browser;
#[path="../../../src-tauri/src/browser_open_request.rs"] mod browser_open_request;
#[path="../../../src-tauri/src/helpdesk_tool_setup.rs"] mod helpdesk_tool_setup;
#[tauri::command]
fn qa_tool_window_exists(app:tauri::AppHandle)->bool {
 app.get_webview_window(helpdesk_tool_setup::HELPDESK_TOOL_SETUP_WINDOW).is_some()
}
#[tauri::command]
fn qa_context()->Result<Value,String>{eprintln!("ATZ_NATIVE_QA_CONTEXT_REQUESTED");let data=std::env::var("ATZ_QA_CONTEXT").map_err(|e|e.to_string())?;serde_json::from_str(&data).map_err(|e|e.to_string())}
#[tauri::command]
fn list_browser_profiles()->Value {
    json!([
        {"id":"chrome:Profile 1","browserId":"chrome","browserName":"Chrome","profileDirectory":"Profile 1","profileName":"QA fixture","accountLabel":null},
        {"id":"chrome:Default","browserId":"chrome","browserName":"Chrome","profileDirectory":"Default","profileName":"QA second profile","accountLabel":null}
    ])
}
#[tauri::command]
async fn agent_runtime_request(window:tauri::Window,path:String,method:String,body:Option<Value>)->Result<Value,String>{
 let label=window.label();
 let allowed=if path==helpdesk_tool_setup::HELPDESK_TOOL_SETUP_PATH {
  let operation=body.as_ref().and_then(|value|value.get("operation")).and_then(Value::as_str);
  helpdesk_tool_setup::helpdesk_tool_setup_operation_allowed(label,operation)
 } else {
  label=="main"&&matches!(path.as_str(),"/api/agent-runtime/workroom-browser"|"/api/agent-runtime/terminals"|"/api/agent-runtime/workroom-teams"|"/qa-agent"|"/qa-human"|"/qa-end-workroom"|"/qa-helpdesk")
 };
 if method!="POST"||!allowed{return Err("QA route refused".into());}
 tauri::async_runtime::spawn_blocking(move||{
  let port:u16=std::env::var("ATZ_QA_PORT").unwrap().parse().unwrap();let mut socket=std::net::TcpStream::connect(("127.0.0.1",port)).map_err(|e|e.to_string())?;socket.set_read_timeout(Some(std::time::Duration::from_secs(25))).unwrap();
  let body=serde_json::to_string(&body.unwrap_or(json!({}))).unwrap();write!(socket,"POST {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).map_err(|e|e.to_string())?;
  let mut response=String::new();socket.read_to_string(&mut response).map_err(|e|e.to_string())?;let (headers,data)=response.split_once("\r\n\r\n").ok_or("Invalid QA response")?;let status=headers.split_whitespace().nth(1).unwrap().parse::<u16>().unwrap();let data:Value=serde_json::from_str(data).map_err(|e|e.to_string())?;Ok(json!({"status":status,"body":data}))
 }).await.map_err(|e|e.to_string())?
}
#[tauri::command]
fn qa_finish(app:tauri::AppHandle,report:Value){let pass=report["passed"]==true;println!("ATZ_WORKROOM_NATIVE_QA:{}",report);app.exit(if pass{0}else{1});}
// The fixture's geometry probes, one bounded line each: WKWebView does not forward console output, and the runner copies
// these lines into report.json whether the run passes or fails.
#[tauri::command]
fn qa_log(line:String){let line:String=line.chars().filter(|c|!c.is_control()).take(16000).collect();println!("ATZ_NATIVE_QA_PROBE:{line}");}
// An occluded or hidden WKWebView suspends requestAnimationFrame, and a launch from a terminal cannot count on macOS
// activating it: a preceding run or browser test may leave another app in front. Float the window above normal
// windows on every Space, then show and focus it. Focus is best effort (cooperative activation may refuse it), so the
// fixture reports document.visibilityState and hasFocus() alongside this window state when frames stall.
// The float lasts only while the window is being reclaimed: at launch until the viewport calibration has its frames,
// and after a stall until frames return. qa_lower then makes it a normal window again, still in front, so the run does
// not keep covering the person's other windows on every Space.
fn float(window:&tauri::WebviewWindow,on:bool)->tauri::Result<()>{window.set_visible_on_all_workspaces(on)?;window.set_always_on_top(on)}
fn raise(app:&tauri::AppHandle,window:&tauri::WebviewWindow)->tauri::Result<()>{
 float(window,true)?;window.unminimize()?;window.show()?;
 #[cfg(target_os="macos")] app.show()?;
 window.set_focus()
}
#[tauri::command]
fn qa_raise(app:tauri::AppHandle,window:tauri::WebviewWindow,focus_controls:Option<bool>)->Result<Value,String>{
 raise(&app,&window).map_err(|e|e.to_string())?;
 // An explicit toolbar gesture places the WK controls in the responder chain. Raising the NSWindow alone can leave CEF there.
 if focus_controls==Some(true){window.as_ref().set_focus().map_err(|e|e.to_string())?;}
 let state=|r:tauri::Result<bool>|r.map_err(|e|e.to_string());
 Ok(json!({"visible":state(window.is_visible())?,"focused":state(window.is_focused())?,"minimized":state(window.is_minimized())?}))
}
/// One native browser action for the sign-in fixture commands, on the main thread as the production command runs it.
async fn qa_native(app:&tauri::AppHandle,window:&tauri::WebviewWindow,session:&str,op:&str,url:Option<String>)->Result<Value,String>{
 let (tx,rx)=std::sync::mpsc::sync_channel(1);let (w,s,o)=(window.clone(),session.to_owned(),op.to_owned());
 app.run_on_main_thread(move||{let r=w.ns_window().map_err(|e|e.to_string()).and_then(|n|agentstoz_workroom_browser::action(n,w.label(),&s,&o,url.as_deref(),None,None,None));let _=tx.send(r);}).map_err(|e|e.to_string())?;
 tauri::async_runtime::spawn_blocking(move||rx.recv_timeout(std::time::Duration::from_secs(10)).map_err(|e|e.to_string()).and_then(|r|r)).await.map_err(|e|e.to_string())?
}
async fn qa_fill_state(app:&tauri::AppHandle,window:&tauri::WebviewWindow,session:&str)->Result<String,String>{
 for _ in 0..100{let s=qa_native(app,window,session,"qa-native-fill-status",None).await?;match s["state"].as_str(){Some("waiting")|None=>tokio_sleep(100).await,Some(v)=>return Ok(v.to_owned())}}
 Err("unknown".into())
}
async fn tokio_sleep(ms:u64){let _=tauri::async_runtime::spawn_blocking(move||std::thread::sleep(std::time::Duration::from_millis(ms))).await;}
/// Fixture stand-in for src-tauri's `fill_workroom_browser_sign_in` (same name, same answer shape and codes). No keychain and no
/// LocalAuthentication: the secret is the injected fixture pair inside native `qa-signin-fill`. Protection, the wait for the
/// focused field and the isolated-world fill are the production native path.
#[tauri::command]
async fn fill_workroom_browser_sign_in(app:tauri::AppHandle,window:tauri::WebviewWindow,session_id:String)->Result<Value,String>{
 let status=qa_native(&app,&window,&session_id,"status",None).await?;
 let url=status["url"].as_str().ok_or("unavailable")?.to_owned();let rest=url.strip_prefix("http://").ok_or("wrong-origin")?;
 let origin=format!("http://{}",rest.split('/').next().unwrap_or_default());
 qa_native(&app,&window,&session_id,"qa-protect",None).await.map_err(|_|"human-turn".to_string())?;
 let mut ready=false;for _ in 0..80{if qa_native(&app,&window,&session_id,"qa-protect-status",None).await?["ready"]==true{ready=true;break;}tokio_sleep(50).await;}
 if !ready{return Err("human-turn".into());}
 qa_native(&app,&window,&session_id,"qa-focus",None).await?;tokio_sleep(300).await;
 qa_native(&app,&window,&session_id,"qa-signin-fill",Some(origin.clone())).await.map_err(|_|"human-turn".to_string())?;
 match qa_fill_state(&app,&window,&session_id).await?.as_str(){
  "filled"=>Ok(json!({"outcome":"filled","origin":origin,"account":"qa•••@example.test","tab":"main"})),"refused"=>Err("human-turn".into()),_=>Err("unknown".into())
 }
}
/// Fixture stand-in for src-tauri's `release_workroom_browser_sign_in`: the production empty-field check and release.
#[tauri::command]
async fn release_workroom_browser_sign_in(app:tauri::AppHandle,window:tauri::WebviewWindow,session_id:String,tab:Option<String>)->Result<String,String>{
 let _=tab;
 if let Err(e)=qa_native(&app,&window,&session_id,"qa-signin-clear",None).await{return Err(if e.contains("loading"){"loading"}else if e.contains("not-protected"){"not-protected"}else{"held"}.into());}
 match qa_fill_state(&app,&window,&session_id).await?.as_str(){
  "filled"=>{qa_native(&app,&window,&session_id,"qa-signin-release",None).await.map_err(|_|"held".to_string())?;Ok("released".into())},
  _=>Err("held".into())
 }
}
#[tauri::command]
fn qa_lower(window:tauri::WebviewWindow)->Result<(),String>{float(&window,false).map_err(|e|e.to_string())}
// Keep the production lazy CEF startup inside the isolated QA profile.
fn legacy_app_data_dir()->Result<std::path::PathBuf,String>{std::env::var_os("ATZ_QA_ROOT").map(std::path::PathBuf::from).ok_or_else(||"Missing QA directory".to_string())}
fn main(){
 let root=std::path::PathBuf::from(std::env::var("ATZ_QA_ROOT").expect("explicit temporary QA root required"));
 assert!(root.is_absolute()&&root.starts_with(std::env::temp_dir())&&root.exists());

 let app=tauri::Builder::default().invoke_handler(tauri::generate_handler![qa_context,list_browser_profiles,qa_tool_window_exists,helpdesk_tool_setup::open_helpdesk_tool_setup,helpdesk_tool_setup::close_helpdesk_tool_setup,agent_runtime_request,qa_finish,qa_log,qa_raise,qa_lower,fill_workroom_browser_sign_in,release_workroom_browser_sign_in,workroom_browser::workroom_browser_native,browser_open_request::browser_open_request,browser_open_request::browser_open_take,browser_open_request::browser_open_finish]).setup(move |app|{
  let window=app.get_webview_window("main").unwrap();window.set_zoom(0.625)?;
  // The rendered native check requires an on-screen window (see raise): start centred on the main display, in front,
  // floating until the fixture's calibration lowers it.
  window.center()?;raise(app.handle(),&window)?;

  // QA only: the runner's private socket stands in for the sidecar's inherited endpoint. The real app never connects
  // by path; it only serves the socket pair it created at spawn.
  if let Some(socket)=std::env::var_os("ATZ_QA_DEVTOOLS_SOCKET").map(std::path::PathBuf::from){
   let contained=socket.is_absolute()&&socket.starts_with(std::env::temp_dir())&&!socket.components().any(|c|matches!(c,std::path::Component::ParentDir));
   if !contained{return Err(std::io::Error::other("ATZ_QA_DEVTOOLS_SOCKET must be inside the temporary directory").into());}
   let stream=std::os::unix::net::UnixStream::connect(&socket)?;let handle=app.handle().clone();
   agentstoz_workroom_browser::devtools_bridge::serve_link(stream,std::sync::Arc::new(move|task:Box<dyn FnOnce()+Send>|{let _=handle.run_on_main_thread(task);}));
   eprintln!("ATZ_NATIVE_QA_DEVTOOLS_LINKED");
  }
  eprintln!("ATZ_NATIVE_QA_SETUP_READY");Ok(())
 }).build(tauri::generate_context!()).unwrap();
 let started=std::time::Instant::now();
 let mark=move |stage:&str| eprintln!("ATZ_WORKROOM_NATIVE_EXIT_PHASE {stage} pid={} ms={}",std::process::id(),started.elapsed().as_millis());
 let code=app.run_return(move |_,event|{
  if matches!(event,tauri::RunEvent::Exit){
   mark("views-enter");
   agentstoz_workroom_browser::before_exit();
   mark("views-released");
  }
 });
 mark("app-returned");
 workroom_browser::shutdown_engine();
 mark("engine-released");
 println!("ATZ_WORKROOM_NATIVE_CLEAN_EXIT:{code}");
 std::process::exit(code);
}
