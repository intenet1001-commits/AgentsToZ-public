//! Native Workroom Chromium. Trusted state lives in the host; no page title/main-world variable can acknowledge control.
use cef::*;
mod shortcut;
pub mod credential_fill;
pub mod devtools_bridge;
mod tab_ownership;
mod login_offer;
use serde_json::{json,Value};
use std::{cell::RefCell,collections::HashMap,ffi::c_void,path::{Path,PathBuf},sync::{Arc,Mutex,atomic::{AtomicBool,Ordering}}};
extern "C" {
 fn atz_install_cef_protocol();fn atz_create_container(window:*mut c_void,x:f64,y:f64,w:f64,h:f64)->*mut c_void;
 fn atz_container_frame(view:*mut c_void,x:f64,y:f64,w:f64,h:f64)->bool;fn atz_container_hidden(view:*mut c_void,hidden:bool);fn atz_container_announce_initial_hidden(view:*mut c_void);fn atz_container_input(view:*mut c_void,enabled:bool);fn atz_release_container(view:*mut c_void);
 fn atz_container_visible(view:*mut c_void)->bool;
 fn atz_present_held_dialog(view:*mut c_void,kind:i32,message:*const std::ffi::c_char,default_text:*const std::ffi::c_char,token:u64)->bool;fn atz_dismiss_held_dialog(token:u64);
 #[cfg(feature="fixtures")]fn atz_qa_window_count()->u32;
 fn atz_container_window(view:*mut c_void)->*mut c_void;
 fn atz_container_rect(view:*mut c_void,out:*mut f64);
 fn atz_container_window_rect(view:*mut c_void,out:*mut f64);
 fn atz_popup_host(window:*mut c_void,host:*const std::ffi::c_char);
 fn atz_create_popup(container:*mut c_void,host:*const std::ffi::c_char)->*mut c_void;
 fn atz_container_blocked(view:*mut c_void)->u64;fn atz_container_focused(view:*mut c_void)->bool;fn atz_forward_shortcut(view:*mut c_void,event:*mut u8,payload:*const std::ffi::c_char)->bool;
 fn atz_credential_environment(view:*mut c_void)->bool;
 #[cfg(feature="fixtures")]fn atz_qa_credential_environment_failures(view:*mut c_void)->u32;
 #[cfg(feature="fixtures")]fn atz_qa_input(view:*mut c_void,kind:i32);
 #[cfg(feature="fixtures")]fn atz_qa_dialog_cancel()->bool;
 #[cfg(feature="fixtures")]fn atz_qa_password_keys(view:*mut c_void);
 #[cfg(feature="fixtures")]fn atz_qa_password_one(view:*mut c_void);
 #[cfg(feature="fixtures")]fn atz_popup_geometry(window:*mut c_void,out:*mut f64);fn atz_popup_content(window:*mut c_void)->*mut c_void;fn atz_destroy_popup(window:*mut c_void);fn atz_detach_browser_view(view:*mut c_void);
 fn atz_start_pump(callback:extern "C" fn());fn atz_schedule_pump(delay:i64);fn atz_stop_pump();fn atz_drain_close_events();
}
static READY:AtomicBool=AtomicBool::new(false);
static PUMPS:std::sync::atomic::AtomicU64=std::sync::atomic::AtomicU64::new(0);
static SCHEDULES:std::sync::atomic::AtomicU64=std::sync::atomic::AtomicU64::new(0);
static LOGIN_SUBMITS:std::sync::atomic::AtomicU64=std::sync::atomic::AtomicU64::new(0);
#[cfg(feature="fixtures")]static QA_DROP_USED:AtomicBool=AtomicBool::new(false);
thread_local!{static RUNTIME:RefCell<Option<Runtime>>=const{RefCell::new(None)};}
#[derive(Default)]struct Shared{recent_state:Option<recently_closed::State>,
 /// 「이 프로필에 로그인 저장」: the origin of the last form a person sent after typing on it, and a counter (login_offer).
 login_submit:Option<(String,u64)>,asleep:Option<(String,String)>,typed:bool,blank_ahead:bool,sleep_probe:Option<(u64,std::time::Instant)>,session:String,tab:String,title:String,progress:f64,load_error:Option<Value>,renderer_gone:Option<&'static str>,console_errors:u64,container:usize,target:Option<String>,human:bool,closed:bool,closing:bool,secret_protected:bool,ai_alert:Option<JsdialogCallback>,
 /// A per-tab lease (tab_ownership): only `unlock{tab}` gives it back; a tabless lock/unlock never touches it.
 lease_locked:bool,
 /// The lent tab's own target, for that tab and for each `ai<n>` tab opened with it as anchor.
 lease_anchor:Option<String>,
 /// A confirm, prompt or leave-page question of a lent tab, held without a window for the person (B1).
 held_dialog:Option<HeldDialog>,
link_origin:Option<String>,document_generation:u64,next_credential_id:i32,credential:Option<credential_fill::Pending>,sign_in_secret:Option<zeroize::Zeroizing<String>>,popups:HashMap<i32,Browser>,pending_windows:HashMap<(i32,i32),usize>,notice:Option<String>,downloads:u32,uploads:u32,approved_downloads:Vec<ApprovedDownload>,saving:HashMap<u32,Saving>,target_results:u32,target_failures:u32,last_target_error:Option<i64>,devtools_attaches:u32,devtools_detaches:u32,#[cfg(feature="fixtures")]qa_drop_target:bool,#[cfg(feature="fixtures")]qa_fill_state:Option<&'static str>,#[cfg(feature="fixtures")]qa_fill_rx:Option<std::sync::mpsc::Receiver<credential_fill::Outcome>>}
mod personal_space;
mod recently_closed;

struct View{browser:Browser,container:*mut c_void,context:RequestContext,registration:Registration,shared:Arc<Mutex<Shared>>,window:String,session:String,profile_key:String,target_probes:u8,target_sends:u8,last_target_probe:Option<std::time::Instant>,created:std::time::Instant,navigations:u32}
struct Runtime{root:PathBuf,views:HashMap<String,View>,recent:recently_closed::Cache,pending:HashMap<String,(RequestContext,Arc<AtomicBool>,String)>}
pub struct Engine{loader:library_loader::LibraryLoader}
wrap_browser_process_handler!{struct Process;impl BrowserProcessHandler{
 fn on_context_initialized(&self){READY.store(true,Ordering::SeqCst);}
 fn on_schedule_message_pump_work(&self,delay_ms:i64){SCHEDULES.fetch_add(1,Ordering::Relaxed);unsafe{atz_schedule_pump(delay_ms);}}
}}
wrap_app!{struct CefApp;impl App{
 fn browser_process_handler(&self)->Option<BrowserProcessHandler>{Some(Process::new())}
 fn on_before_command_line_processing(&self,_process_type:Option<&CefString>,line:Option<&mut CommandLine>){if let Some(line)=line{
  #[cfg(feature="fixtures")]
  line.append_switch(Some(&CefString::from("use-mock-keychain")));
  // Chromium hard-links the running executable into a temporary code_sign_clone, after which the kernel reports that
  // clone as Main's path. The sidecar's private link pins the installed /Applications path, so the clone silently
  // disabled every phone feature on this Mac (TransportError2 on 「AI에 맡기기」, 2026-11-18). The installer already
  // replaces the app only after quitting it, which is what the clone protects against.
  // ⚠️ Every build needs this, not only fixtures: 8addc178 put it in the fixtures-only handler, so the installed
  // v2882/v2883 still ran Main from code_sign_clone (measured on 3호, 2026-11-18). Merge with any value already set,
  // because the last disable-features switch replaces the earlier ones.
  let name=CefString::from("disable-features");
  let existing=if line.has_switch(Some(&name))!=0{CefString::from(&line.switch_value(Some(&name))).to_string()}else{String::new()};
  line.append_switch_with_value(Some(&name),Some(&CefString::from(features_with_code_sign_clone_off(&existing).as_str())));}}
}}
/// `existing` plus MacAppCodeSignClone, once.
fn features_with_code_sign_clone_off(existing:&str)->String{
 let mut features:Vec<&str>=existing.split(',').map(str::trim).filter(|f|!f.is_empty()).collect();
 if !features.contains(&"MacAppCodeSignClone"){features.push("MacAppCodeSignClone");}
 features.join(",")
}
wrap_request_context_handler!{struct ProfileReady{ready:Arc<AtomicBool>,}impl RequestContextHandler{
 fn on_request_context_initialized(&self,_context:Option<&mut RequestContext>){self.ready.store(true,Ordering::SeqCst);}
}}
wrap_focus_handler!{struct Focus{shared:Arc<Mutex<Shared>>,}impl FocusHandler{
 fn on_set_focus(&self,_browser:Option<&mut Browser>,source:FocusSource)->i32{i32::from(source==FocusSource::NAVIGATION||!self.shared.lock().unwrap().human)}
}}
/// Why a page's renderer stopped, from CEF's termination status. A V8 that cannot reserve its code range (a helper
/// signed without `cs.allow-jit`, 2026-11-07) or memory pressure ends the renderer, and the page never draws: without
/// this the Workroom could only say 「주소를 확인하세요」.
fn renderer_gone_reason(status:TerminationStatus)->&'static str{
 if status==TerminationStatus::PROCESS_OOM{"oom"}else if status==TerminationStatus::PROCESS_CRASHED{"crashed"}
 else if status==TerminationStatus::PROCESS_WAS_KILLED{"killed"}else if status==TerminationStatus::LAUNCH_FAILED{"launch-failed"}
 else if status==TerminationStatus::INTEGRITY_FAILURE{"integrity"}else{"abnormal"}
}
// `record` is only set for a Workroom's own page: a sign-in popup's renderer is not the page the person is looking at.
wrap_request_handler!{struct RequestGuard{shared:Arc<Mutex<Shared>>,record:bool,}impl RequestHandler{
 fn on_before_browse(&self,_browser:Option<&mut Browser>,frame:Option<&mut Frame>,request:Option<&mut Request>,_user_gesture:i32,_is_redirect:i32)->i32{
  if self.record&&self.shared.lock().unwrap().recent_state.is_some(){return 1;}
  let (url,method)=request.map(|r|(CefString::from(&r.url()).to_string(),CefString::from(&r.method()).to_string())).unwrap_or_default();
  // A person's own sign-in: their typed form on an https page goes out. Only the sending page's origin is kept (login_offer).
  if self.record&&_is_redirect==0&&frame.as_ref().is_some_and(|f|f.is_main()!=0){
   let from=frame.as_ref().map(|f|CefString::from(&f.url()).to_string()).unwrap_or_default();let mut s=self.shared.lock().unwrap();
   if let Some(origin)=login_offer::submitted_sign_in(&method,&from,&url,s.human,s.typed,s.secret_protected){s.login_submit=Some((origin,LOGIN_SUBMITS.fetch_add(1,Ordering::Relaxed)+1));}
  }
  if self.record&&_is_redirect!=0&&frame.as_ref().is_some_and(|f|f.is_main()!=0){let mut s=self.shared.lock().unwrap();if s.link_origin.as_ref().is_some_and(|expected|url::Url::parse(&url).ok().is_none_or(|u|u.origin().ascii_serialization()!=*expected)){s.link_origin=None;s.notice=Some("link-redirect-blocked".into());return 1;}}
  let refused=!(url.starts_with("https://")||url.starts_with("http://")||url=="about:blank"||url==SLEEP_URL);
  // A new main-frame navigation (an address, a reload) starts a new renderer: the earlier one's end no longer applies.
  if self.record&&!refused&&frame.is_some_and(|f|f.is_main()!=0){let mut s=self.shared.lock().unwrap();s.renderer_gone=None;s.document_generation=s.document_generation.saturating_add(1);}
  i32::from(refused)
 }
 fn on_render_process_terminated(&self,_browser:Option<&mut Browser>,status:TerminationStatus,_error_code:i32,_error_string:Option<&CefString>){
  if self.record{self.shared.lock().unwrap().renderer_gone=Some(renderer_gone_reason(status));}
 }
 fn on_open_urlfrom_tab(&self,_browser:Option<&mut Browser>,_frame:Option<&mut Frame>,_target_url:Option<&CefString>,_target_disposition:WindowOpenDisposition,_user_gesture:i32)->i32{1}
}}
thread_local!{static POPUP_BROWSERS:RefCell<HashMap<usize,Browser>>=RefCell::new(HashMap::new());}
#[no_mangle]
pub extern "C" fn atz_popup_requested_close(window:*mut c_void)->bool{
 let browser=POPUP_BROWSERS.with(|map|map.borrow().get(&(window as usize)).cloned());
 browser.and_then(|browser|browser.host()).is_none_or(|host|host.try_close_browser()!=0)
}
wrap_life_span_handler!{struct Life{shared:Arc<Mutex<Shared>>,popup_window:usize,}impl LifeSpanHandler{
 fn on_before_popup(&self,browser:Option<&mut Browser>,_frame:Option<&mut Frame>,popup_id:i32,target_url:Option<&CefString>,_target_frame_name:Option<&CefString>,_target_disposition:WindowOpenDisposition,_user_gesture:i32,_popup_features:Option<&PopupFeatures>,window_info:Option<&mut WindowInfo>,client:Option<&mut Option<Client>>,_settings:Option<&mut BrowserSettings>,_extra_info:Option<&mut Option<DictionaryValue>>,_no_javascript_access:Option<&mut i32>)->i32{
  let url=target_url.map(|u|u.to_string()).unwrap_or_default();let mut state=self.shared.lock().unwrap();
  if !state.human||state.closing||state.secret_protected||_user_gesture==0||state.popups.len()+state.pending_windows.len()>=3||!(url.is_empty()||url=="about:blank"||url.starts_with("https://")||url.starts_with("http://")){state.notice=Some("popup-needs-human".into());return 1;}
  let (Some(info),Some(client))=(window_info,client)else{return 1;};
  let mut host=popup_url(&url);if host.as_bytes().is_empty(){host=popup_url(&browser.as_ref().and_then(|b|b.main_frame()).map(|f|CefString::from(&f.url()).to_string()).unwrap_or_default());}
  let window=unsafe{atz_create_popup(state.container as *mut c_void,host.as_ptr())};if window.is_null(){return 1;}
  let key=(browser.map(|b|b.identifier()).unwrap_or_default(),popup_id);state.pending_windows.insert(key,window as usize);drop(state);
  *info=WindowInfo{runtime_style:RuntimeStyle::ALLOY,..Default::default()}.set_as_child(unsafe{atz_popup_content(window)},&Rect{x:0,y:0,width:600,height:680});
  *client=Some(PageClient::new(self.shared.clone(),window as usize));0
 }
 fn on_before_popup_aborted(&self,browser:Option<&mut Browser>,popup_id:i32){let key=(browser.map(|b|b.identifier()).unwrap_or_default(),popup_id);let window=self.shared.lock().unwrap().pending_windows.remove(&key);if let Some(window)=window{unsafe{atz_destroy_popup(window as *mut c_void);}}}
 fn on_after_created(&self,browser:Option<&mut Browser>){if self.popup_window!=0{if let Some(browser)=browser{let mut state=self.shared.lock().unwrap();state.pending_windows.retain(|_,window|*window!=self.popup_window);state.popups.insert(browser.identifier(),browser.clone());let closing=state.closing;drop(state);POPUP_BROWSERS.with(|map|map.borrow_mut().insert(self.popup_window,browser.clone()));if closing{if let Some(host)=browser.host(){host.close_browser(1);}}}}}
 fn do_close(&self,browser:Option<&mut Browser>)->i32{
  if self.popup_window!=0{return 0;} // Native popup delegate follows TryCloseBrowser's two-phase close.
  // The Workroom window contains trusted UI as well. Destroy only CEF's child
  // view; its deallocator notifies CEF's WindowDestroyed, then OnBeforeClose.
  if let Some(host)=browser.and_then(|browser|browser.host()){unsafe{atz_detach_browser_view(host.window_handle());}}1
 }
 fn on_before_close(&self,browser:Option<&mut Browser>){let mut state=self.shared.lock().unwrap();if self.popup_window!=0{if let Some(browser)=browser{state.popups.remove(&browser.identifier());}drop(state);POPUP_BROWSERS.with(|map|map.borrow_mut().remove(&self.popup_window));unsafe{atz_destroy_popup(self.popup_window as *mut c_void);}}else{state.closed=true;let key=view_key(&state.session,Some(state.tab.as_str())).unwrap_or_default();drop(state);devtools_bridge::view_closed(&key);}}
}}
wrap_dialog_handler!{struct Files{shared:Arc<Mutex<Shared>>,}impl DialogHandler{
 fn on_file_dialog(&self,_browser:Option<&mut Browser>,_mode:FileDialogMode,_title:Option<&CefString>,_default_file_path:Option<&CefString>,_accept_filters:Option<&mut CefStringList>,_accept_extensions:Option<&mut CefStringList>,_accept_descriptions:Option<&mut CefStringList>,callback:Option<&mut FileDialogCallback>)->i32{
  let mut state=self.shared.lock().unwrap();if !state.human{state.notice=Some("file-needs-human".into());if let Some(cb)=callback{cb.cancel();}return 1;}state.uploads+=1;drop(state);
  #[cfg(feature="fixtures")]{if let Some(cb)=callback{if let Ok(root)=std::env::var("ATZ_QA_ROOT"){let mut paths=CefStringList::new();paths.append(&Path::new(&root).join("upload-probe.txt").to_string_lossy());cb.cont(Some(&mut paths));return 1;}}}
  0 // CEF's native file chooser; only the human chooses a file.
 }
}}
wrap_download_handler!{struct Downloads{shared:Arc<Mutex<Shared>>,}impl DownloadHandler{
 fn can_download(&self,_browser:Option<&mut Browser>,url:Option<&CefString>,request_method:Option<&CefString>)->i32{
  let mut state=self.shared.lock().unwrap();if state.human{return 1;}
  let url:String=url.map(|u|u.to_string()).unwrap_or_default();
  // A download the person approved in the browser bar (`approved_download`): that exact address, once each, in time.
  if state.approved_downloads.iter().any(|a|a.url==url&&std::time::Instant::now()<a.deadline){return 1;}
  state.notice=Some("download-needs-human".into());let key=view_key(&state.session,Some(state.tab.as_str())).ok();drop(state);
  // The AI that clicked hears of it in its next observation (the host strips the query); CDP has no event for this.
  // The method tells the host whether it may ask the person to save it (only a plain GET can be started again).
  if let Some(key)=key{let url:String=url.chars().take(2048).collect();let method:String=request_method.map(|m|m.to_string()).unwrap_or_default().chars().take(16).collect();devtools_bridge::notify(&key,"AgentsToZ.downloadRefused",json!({"url":url,"method":method}));}
  0
 }
 fn on_before_download(&self,_browser:Option<&mut Browser>,download_item:Option<&mut DownloadItem>,suggested_name:Option<&CefString>,callback:Option<&mut BeforeDownloadCallback>)->i32{
  let mut state=self.shared.lock().unwrap();
  if !state.human{
   // Only an approved address is saved, into the folder the host chose: no dialog, never opened. The file's name is the
   // server's (Content-Disposition, which CEF hands over as the suggested name) once it is made plain (`download_name`),
   // and never replaces a file that is there or that another approved download is writing.
   let Some(item)=download_item else{return 1;};let (url,original)=(CefString::from(&item.url()).to_string(),CefString::from(&item.original_url()).to_string());
   let now=std::time::Instant::now();
   let Some(index)=state.approved_downloads.iter().position(|a|(a.url==url||a.url==original)&&now<a.deadline) else{return 1;};
   let approved=state.approved_downloads.remove(index);
   let suggested=suggested_name.map(|n|n.to_string()).unwrap_or_default();
   let taken:Vec<String>=state.saving.values().map(|s|s.file.clone()).chain(state.approved_downloads.iter().map(|a|a.path.clone())).collect();
   let file=download_target(Path::new(&approved.path),&suggested,&taken);
   state.saving.insert(item.id(),Saving{key:approved.path.clone(),file:file.clone()});state.downloads+=1;let key=view_key(&state.session,Some(state.tab.as_str())).ok();drop(state);
   // The host hears that the file began, and its final name: an approved download that never gets here reports no end.
   if let Some(key)=key{devtools_bridge::notify(&key,"AgentsToZ.downloadStarted",json!({"path":approved.path,"file":file}));}
   if let Some(cb)=callback{cb.cont(Some(&CefString::from(file.as_str())),0);}
   return 1;
  }
  state.downloads+=1;drop(state);
  if let Some(cb)=callback{
   #[cfg(feature="fixtures")]{if let Ok(root)=std::env::var("ATZ_QA_ROOT"){cb.cont(Some(&CefString::from(Path::new(&root).join("download-probe.txt").to_string_lossy().as_ref())),0);return 1;}}
   cb.cont(None,1); // Native Save dialog; never accept a page-supplied filesystem path.
  }1
 }
 fn on_download_updated(&self,_browser:Option<&mut Browser>,download_item:Option<&mut DownloadItem>,callback:Option<&mut DownloadItemCallback>){
  let Some(item)=download_item else{return;};let mut state=self.shared.lock().unwrap();
  let id=item.id();let Some(saving)=state.saving.get(&id).cloned() else{return;};
  let received=item.received_bytes();
  // An approved file is bounded: past the cap it is cancelled, and the host hears that it failed.
  if item.is_in_progress()!=0&&received>APPROVED_DOWNLOAD_BYTES{if let Some(cb)=callback{cb.cancel();}return;}
  let done=if item.is_complete()!=0{Some("saved")}else if item.is_canceled()!=0||item.is_interrupted()!=0{Some("failed")}else{None};
  let Some(done)=done else{return;};
  state.saving.remove(&id);let key=view_key(&state.session,Some(state.tab.as_str())).ok();drop(state);
  if let Some(key)=key{devtools_bridge::notify(&key,"AgentsToZ.downloadFinished",json!({"path":saving.key,"file":saving.file,"state":done,"bytes":received.max(0)}));}
 }
}}
/// One download the person approved for the AI (browser bar 「허용」): the exact address and the name the host reserved.
struct ApprovedDownload{url:String,path:String,deadline:std::time::Instant}
/// An approved download being written: the host's reserved path (`key`, how the host names it) and the file it lands in.
#[derive(Clone)]struct Saving{key:String,file:String}
/// At most this many approved downloads wait to begin or are being written in one view at a time.
const APPROVED_DOWNLOADS:usize=4;
/// A server's file name made plain for this folder: its last path part only, no control characters, separators or `:`,
/// never hidden (no leading dot), at most 200 UTF-8 bytes with its extension kept. None when nothing is left.
pub(crate) fn download_name(suggested:&str)->Option<String>{
 let last=suggested.rsplit(['/','\\']).next().unwrap_or("");
 let plain:String=last.chars().map(|c|if c.is_control()||c==':'{'_'}else{c}).collect();
 let plain=plain.trim().trim_start_matches(['.',' ']).trim_end_matches(['.',' ']).trim();
 let cut=fit_name_bytes(plain,DOWNLOAD_NAME_BYTES);
 (!cut.is_empty()).then_some(cut)
}
/// A file name's longest UTF-8 length here: APFS allows 255 bytes, and « (999)» may still be added before the extension.
const DOWNLOAD_NAME_BYTES:usize=200;
/// `name` cut to at most `limit` UTF-8 bytes on a character boundary, keeping a short extension (up to 16 bytes) whole.
pub(crate) fn fit_name_bytes(name:&str,limit:usize)->String{
 if name.len()<=limit{return name.to_string();}
 let (stem,ext)=match name.rfind('.'){Some(i) if i>0&&name.len()-i<=16=>(&name[..i],&name[i..]),_=>(name,"")};
 let room=limit-ext.len();let mut end=0;
 for (i,c) in stem.char_indices(){if i+c.len_utf8()>room{break;}end=i+c.len_utf8();}
 let stem=stem[..end].trim_end_matches(['.',' ']);
 format!("{stem}{ext}")
}
/// Where an approved download lands: the host's folder, the server's name when it has a plain one (else the host's
/// reserved name), with « (2)» … before the extension while that name is on disk or taken by another approved download.
pub(crate) fn download_target(reserved:&Path,suggested:&str,taken:&[String])->String{
 let folder=reserved.parent().unwrap_or(Path::new("/"));
 let fallback=reserved.file_name().map(|n|n.to_string_lossy().into_owned()).unwrap_or_else(||"download".into());
 let name=download_name(suggested).unwrap_or(fallback);
 let (stem,ext)=match name.rfind('.'){Some(i) if i>0=>(name[..i].to_string(),name[i..].to_string()),_=>(name.clone(),String::new())};
 // The host never creates the reserved path, so a file there was written by another download: it is busy too.
 let busy=|p:&Path|{let s=p.to_string_lossy();p.exists()||taken.iter().any(|t|t.as_str()==s)};
 let mut path=folder.join(&name);
 for n in 2..1000{if !busy(&path){break;}path=folder.join(format!("{stem} ({n}){ext}"));}
 path.to_string_lossy().into_owned()
}
/// An approved download larger than this is cancelled (2 GiB).
const APPROVED_DOWNLOAD_BYTES:i64=2*1024*1024*1024;
/// The host's `AgentsToZ.download` (devtools_bridge validated its shape and that the AI holds the view). The file lands
/// only in a per-session folder under `workroom-browser-downloads` that already exists; nothing opens or runs it.
pub(crate) fn approved_download(view:&str,url:&str,path:&str)->Result<(),&'static str>{
 let target=Path::new(path);
 let folder=target.parent().filter(|p|p.is_dir()&&p.parent().and_then(|g|g.file_name())==Some(std::ffi::OsStr::new("workroom-browser-downloads")));
 if folder.is_none()||target.file_name().is_none()||target.exists(){return Err("Download folder unavailable.");}
 RUNTIME.with(|r|{
  let runtime=r.try_borrow().map_err(|_|"Browser unavailable.")?;let view=runtime.as_ref().and_then(|rt|rt.views.get(view)).ok_or("Browser unavailable.")?;
  let host=view.browser.host().ok_or("Browser unavailable.")?;
  {let mut state=view.shared.lock().unwrap();
   if state.human||state.closed||state.closing||state.secret_protected{return Err("Browser unavailable.");}
   let now=std::time::Instant::now();state.approved_downloads.retain(|a|now<a.deadline);
   if state.saving.len()+state.approved_downloads.len()>=APPROVED_DOWNLOADS{return Err("Too many approved downloads are running.");}
   state.approved_downloads.push(ApprovedDownload{url:url.to_string(),path:path.to_string(),deadline:std::time::Instant::now()+std::time::Duration::from_secs(30)});}
  host.start_download(Some(&CefString::from(url)));Ok(())
 })
}
// Parse the host with Foundation: cef-rs 156 parse_url clones its out-parameter without copying it back.
fn popup_url(url:&str)->std::ffi::CString{std::ffi::CString::new(if url.starts_with("http://")||url.starts_with("https://"){url}else{""}).unwrap_or_default()}
wrap_display_handler!{struct PopupDisplay{window:usize,}impl DisplayHandler{
 fn on_address_change(&self,_browser:Option<&mut Browser>,frame:Option<&mut Frame>,url:Option<&CefString>){if frame.is_some_and(|f|f.is_main()!=0){let host=popup_url(&url.map(|u|u.to_string()).unwrap_or_default());if !host.as_bytes().is_empty(){unsafe{atz_popup_host(self.window as *mut c_void,host.as_ptr());}}}}
}}
// Popup clients deliberately do not publish into their owning tab's page state.
wrap_display_handler!{struct Display{shared:Arc<Mutex<Shared>>,}impl DisplayHandler{
 fn on_title_change(&self,_browser:Option<&mut Browser>,title:Option<&CefString>){let mut s=self.shared.lock().unwrap();s.title=if s.secret_protected{String::new()}else{title.map(|t|t.to_string().chars().take(300).collect()).unwrap_or_default()};}
 fn on_loading_progress_change(&self,_browser:Option<&mut Browser>,progress:f64){self.shared.lock().unwrap().progress=if progress.is_finite(){progress.clamp(0.,1.)}else{0.};}
 fn on_console_message(&self,_browser:Option<&mut Browser>,level:LogSeverity,_message:Option<&CefString>,_source:Option<&CefString>,_line:i32)->i32{let mut s=self.shared.lock().unwrap();if s.secret_protected{return 1;}if level==LogSeverity::ERROR||level==LogSeverity::FATAL{s.console_errors=s.console_errors.saturating_add(1);}0}
}}
wrap_load_handler!{struct Load{shared:Arc<Mutex<Shared>>,}impl LoadHandler{
 fn on_load_start(&self,_browser:Option<&mut Browser>,frame:Option<&mut Frame>,_transition_type:TransitionType){if frame.is_some_and(|f|f.is_main()!=0){let mut s=self.shared.lock().unwrap();s.typed=false;s.load_error=None;s.renderer_gone=None;s.console_errors=0;}}
 fn on_load_end(&self,browser:Option<&mut Browser>,frame:Option<&mut Frame>,_http_status_code:i32){
  let Some(frame)=frame.filter(|f|f.is_main()!=0)else{return};
  let mut s=self.shared.lock().unwrap();s.link_origin=None;
  // A page that just went to sleep sits in Chromium's back-forward cache, alive, for up to ten minutes: memory went
  // up, not down (8 tabs, 1.2 -> 2.0 GB, 2026-11-28). Critical memory pressure is what makes Chromium evict it.
  let slept=s.asleep.is_some()&&CefString::from(&frame.url()).to_string()==SLEEP_URL;drop(s);
  if slept{if let (Some(host),Some(mut params))=(browser.and_then(|b|b.host()),dictionary_value_create()){params.set_string(Some(&CefString::from("level")),Some(&CefString::from("critical")));host.execute_dev_tools_method(0,Some(&CefString::from("Memory.simulatePressureNotification")),Some(&mut params));}}
 }
 fn on_load_error(&self,_browser:Option<&mut Browser>,frame:Option<&mut Frame>,error_code:Errorcode,error_text:Option<&CefString>,failed_url:Option<&CefString>){if error_code!=Errorcode::ABORTED&&frame.is_some_and(|f|f.is_main()!=0){let mut s=self.shared.lock().unwrap();s.link_origin=None;let url=failed_url.map(|u|u.to_string());s.load_error=Some(if s.secret_protected{json!({"code":error_code.get_raw(),"text":null,"url":url.as_deref().map(protected_address)})}else{json!({"code":error_code.get_raw(),"text":error_text.map(|t|t.to_string().chars().take(300).collect::<String>()),"url":url})});}}
}}
wrap_keyboard_handler!{struct Keyboard{shared:Arc<Mutex<Shared>>,}impl KeyboardHandler{
 fn on_pre_key_event(&self,_browser:Option<&mut Browser>,event:Option<&KeyEvent>,os_event:*mut u8,_is_keyboard_shortcut:Option<&mut i32>)->i32{
  let Some(e)=event else{return 0;};
  if e.type_!=KeyEventType::RAWKEYDOWN&&e.type_!=KeyEventType::KEYDOWN{return 0;}
  // Typing since this page loaded is input a sleep would lose (see `sleep`).
  if e.modifiers & sys::cef_event_flags_t::EVENTFLAG_COMMAND_DOWN.0==0{self.shared.lock().unwrap().typed=true;}
  let command=e.modifiers & (sys::cef_event_flags_t::EVENTFLAG_COMMAND_DOWN.0|sys::cef_event_flags_t::EVENTFLAG_ALT_DOWN.0|sys::cef_event_flags_t::EVENTFLAG_CONTROL_DOWN.0)==sys::cef_event_flags_t::EVENTFLAG_COMMAND_DOWN.0;
  let shift=e.modifiers & sys::cef_event_flags_t::EVENTFLAG_SHIFT_DOWN.0!=0;
  let Some(key)=shortcut::canonical_shortcut(e.unmodified_character,e.native_key_code,command,shift)else{return 0;};
  let s=self.shared.lock().unwrap();if !s.human||s.closed||s.closing{return 0;}let container=s.container;
  let payload=json!({"source":"cef","sessionId":&s.session,"tab":&s.tab,"targetId":&s.target,"key":key.to_string()}).to_string();drop(s);
  let Ok(payload)=std::ffi::CString::new(payload)else{return 0;};
  i32::from(unsafe{atz_forward_shortcut(container as *mut c_void,os_event,payload.as_ptr())})
 }
}}
// CEF invokes this visitor synchronously on its UI thread. Refuse if the snapshot is incomplete.
#[derive(Default)]struct History{entries:Vec<(i32,bool)>,urls:Vec<(i32,String)>,current:Option<i32>,total:i32}
wrap_navigation_entry_visitor!{struct HistoryVisitor{history:Arc<Mutex<History>>,}impl NavigationEntryVisitor{
 fn visit(&self,entry:Option<&mut NavigationEntry>,current:i32,index:i32,total:i32)->i32{let mut h=self.history.lock().unwrap();h.total=total;if current!=0{h.current=Some(index);}if let Some(entry)=entry{h.entries.push((index,entry.has_post_data()!=0));h.urls.push((index,CefString::from(&entry.url()).to_string()));}1}
}}
fn safe_history(browser:&Browser,op:&str)->Result<(),String>{
 let host=browser.host().ok_or("Browser host unavailable")?;let history=Arc::new(Mutex::new(History::default()));let mut visitor=HistoryVisitor::new(history.clone());host.navigation_entries(Some(&mut visitor),0);
 let h=history.lock().unwrap();let current=h.current.ok_or("Navigation history unavailable")?;let target=current+match op{"back"=>-1,"forward"=>1,_=>0};
 if h.entries.len()!=h.total as usize{return Err("Navigation history unavailable".into());}
 if h.entries.iter().find(|(i,_)|*i==target).ok_or("Navigation history unavailable")?.1{return Err("reload-would-resubmit".into());}Ok(())
}
// JavaScript dialogs (F8, 2026-11-30). While the AI holds the page (native lock, `human=false`) an alert asks the
// person nothing, and CEF 156's own dialog stayed on screen after the AI accepted it through DevTools
// (Page.handleJavaScriptDialog closes the page's dialog but not that window — seen in real CEF). So an alert is held
// here without a window: DevTools' answer resets it (`on_reset_dialog_state`), and a person who takes control answers
// it (OK, the alert's only button).
// confirm/prompt/leave-page are the person's. On a lent tab (`lease_locked`, 「탭 빌려주기」) CEF's own dialog would open a
// window and take focus from the tab the person is using, visible or not, so the question is held without a window
// (`HeldDialog`) and shown as a sheet once the person holds and sees the tab (`present_or_answer_held`). The AI never
// answers it. Every other view (the frame model's whole lock, every human view) keeps CEF's dialog, as before.
pub(crate) struct HeldDialog{kind:tab_ownership::DialogKind,message:String,default_text:String,cb:JsdialogCallback,token:u64,presented:bool}
static HELD_TOKENS:std::sync::atomic::AtomicU64=std::sync::atomic::AtomicU64::new(1);
// UI thread only: a sheet's answer finds its view by token, without borrowing RUNTIME.
thread_local!{static HELD:RefCell<HashMap<u64,std::sync::Weak<Mutex<Shared>>>>=RefCell::new(HashMap::new());}
const HELD_TEXT:usize=1024;
fn held_text(text:Option<&CefString>)->String{text.map(|t|t.to_string().chars().filter(|c|*c!='\0').take(HELD_TEXT).collect()).unwrap_or_default()}
/// The ownership facts of one view from its shared state (`visible` from AppKit when known).
fn shared_facts(s:&Shared,visible:bool)->tab_ownership::Facts<'static>{
 tab_ownership::Facts{human:s.human,lease_locked:s.lease_locked,agent_tab:agent_tab(&s.tab),closed:s.closed,closing:s.closing,secret_protected:s.secret_protected,popups:!s.popups.is_empty()||!s.pending_windows.is_empty(),held_dialog:s.held_dialog.is_some(),visible,lease_anchor:None}
}
fn hold_dialog(shared:&Arc<Mutex<Shared>>,kind:tab_ownership::DialogKind,message:Option<&CefString>,default_text:Option<&CefString>,callback:Option<&mut JsdialogCallback>)->i32{
 use tab_ownership::DialogPlan;
 let mut s=shared.lock().unwrap();
 if s.recent_state.is_some(){drop(s);if let Some(callback)=callback{callback.cont(0,None);return 1;}return 0;}
 match tab_ownership::dialog_plan(kind,&shared_facts(&s,false)){
  DialogPlan::Cef=>0,
  DialogPlan::HoldAlert=>{let Some(callback)=callback else{return 0};s.ai_alert=Some(callback.clone());1},
  DialogPlan::HoldForPerson=>{
   let Some(callback)=callback else{return 0};
   // CEF runs one dialog at a time; a second question while one is held is answered "cancel/stay".
   if s.held_dialog.is_some(){drop(s);callback.cont(0,None);return 1;}
   let token=HELD_TOKENS.fetch_add(1,Ordering::Relaxed);
   s.held_dialog=Some(HeldDialog{kind,message:held_text(message),default_text:held_text(default_text),cb:callback.clone(),token,presented:false});drop(s);
   HELD.with(|map|{let mut map=map.borrow_mut();map.retain(|_,w|w.strong_count()>0);map.insert(token,Arc::downgrade(shared));});1
  },
 }
}
wrap_jsdialog_handler!{struct Dialogs{shared:Arc<Mutex<Shared>>,}impl JsdialogHandler{
 fn on_jsdialog(&self,_browser:Option<&mut Browser>,_origin_url:Option<&CefString>,dialog_type:JsdialogType,message_text:Option<&CefString>,default_prompt_text:Option<&CefString>,callback:Option<&mut JsdialogCallback>,_suppress_message:Option<&mut i32>)->i32{
  use tab_ownership::DialogKind;
  let kind=if dialog_type==JsdialogType::ALERT{DialogKind::Alert}else if dialog_type==JsdialogType::CONFIRM{DialogKind::Confirm}else if dialog_type==JsdialogType::PROMPT{DialogKind::Prompt}else{return 0};
  hold_dialog(&self.shared,kind,message_text,default_prompt_text,callback)
 }
 fn on_before_unload_dialog(&self,_browser:Option<&mut Browser>,message_text:Option<&CefString>,_is_reload:i32,callback:Option<&mut JsdialogCallback>)->i32{
  hold_dialog(&self.shared,tab_ownership::DialogKind::BeforeUnload,message_text,None,callback)
 }
 // CEF already cancelled what it reset: the callbacks are dropped, never called (calling one after a reset is unsafe).
 fn on_reset_dialog_state(&self,_browser:Option<&mut Browser>){
  let (alert,held)={let mut s=self.shared.lock().unwrap();(s.ai_alert.take(),s.held_dialog.take())};
  if let Some(h)=&held{if h.presented{unsafe{atz_dismiss_held_dialog(h.token);}}}
  drop((alert,held));
 }
}}
// The person took control: an alert held for the AI is theirs now, and it has only one answer.
fn release_alert(shared:&Arc<Mutex<Shared>>){let held=shared.lock().unwrap().ai_alert.take();if let Some(callback)=held{callback.cont(1,None);}}
/// A held question is shown once the person holds the tab and it is shown (unlock{tab}, tabless unlock, frame). A view
/// that is closing answers it "cancel/stay" instead.
fn present_or_answer_held(view:&View){
 let visible=unsafe{atz_container_visible(view.container)};
 let mut s=view.shared.lock().unwrap();
 if s.closed||s.closing{drop(s);cancel_held(&view.shared);return;}
 if !tab_ownership::present_held(&shared_facts(&s,visible)){return;}
 let Some(h)=s.held_dialog.as_mut()else{return};if h.presented{return;}
 let kind=match h.kind{tab_ownership::DialogKind::Confirm=>1,tab_ownership::DialogKind::Prompt=>2,tab_ownership::DialogKind::BeforeUnload=>3,tab_ownership::DialogKind::Alert=>return};
 let (Ok(message),Ok(default_text))=(std::ffi::CString::new(h.message.as_str()),std::ffi::CString::new(h.default_text.as_str()))else{return};
 let token=h.token;h.presented=true;drop(s);
 if !unsafe{atz_present_held_dialog(view.container,kind,message.as_ptr(),default_text.as_ptr(),token)}{if let Some(h)=view.shared.lock().unwrap().held_dialog.as_mut().filter(|h|h.token==token){h.presented=false;}}
}
/// A closing page's held question is answered "cancel/stay" once (never "leave"), before the view closes.
fn cancel_held(shared:&Arc<Mutex<Shared>>){
 let held=shared.lock().unwrap().held_dialog.take();
 if let Some(h)=held{if h.presented{unsafe{atz_dismiss_held_dialog(h.token);}}h.cb.cont(0,None);}
}
/// The person answered a held question's sheet (cocoa.m). Unknown or already-reset tokens do nothing.
#[no_mangle]
pub extern "C" fn atz_held_dialog_answered(token:u64,ok:bool,text:*const std::ffi::c_char){
 let Some(shared)=HELD.with(|map|map.borrow_mut().remove(&token)).and_then(|w|w.upgrade())else{return};
 let held={let mut s=shared.lock().unwrap();if s.held_dialog.as_ref().is_some_and(|h|h.token==token){s.held_dialog.take()}else{None}};
 let Some(h)=held else{return};
 let input=(ok&&h.kind==tab_ownership::DialogKind::Prompt&&!text.is_null()).then(||unsafe{std::ffi::CStr::from_ptr(text)}.to_string_lossy().chars().take(HELD_TEXT).collect::<String>());
 h.cb.cont(i32::from(ok),input.as_deref().map(CefString::from).as_ref());
}
wrap_client!{struct PageClient{shared:Arc<Mutex<Shared>>,popup_window:usize,}impl Client{
 fn display_handler(&self)->Option<DisplayHandler>{Some(if self.popup_window==0{Display::new(self.shared.clone())}else{PopupDisplay::new(self.popup_window)})}
 fn load_handler(&self)->Option<LoadHandler>{(self.popup_window==0).then(||Load::new(self.shared.clone()))}
 fn keyboard_handler(&self)->Option<KeyboardHandler>{(self.popup_window==0).then(||Keyboard::new(self.shared.clone()))}
 fn focus_handler(&self)->Option<FocusHandler>{Some(Focus::new(self.shared.clone()))}
 fn request_handler(&self)->Option<RequestHandler>{Some(RequestGuard::new(self.shared.clone(),self.popup_window==0))}
 fn life_span_handler(&self)->Option<LifeSpanHandler>{Some(Life::new(self.shared.clone(),self.popup_window))}
 fn dialog_handler(&self)->Option<DialogHandler>{Some(Files::new(self.shared.clone()))}
 fn jsdialog_handler(&self)->Option<JsdialogHandler>{(self.popup_window==0).then(||Dialogs::new(self.shared.clone()))}
 fn download_handler(&self)->Option<DownloadHandler>{Some(Downloads::new(self.shared.clone()))}
}}
wrap_dev_tools_message_observer!{struct TargetObserver{shared:Arc<Mutex<Shared>>,key:String,}impl DevToolsMessageObserver{
 // Bridged and attach replies and all child-session traffic are claimed (1); root messages, including the internal id-1
 // discovery reply, continue below (0).
 fn on_dev_tools_message(&self,_browser:Option<&mut Browser>,message:Option<&[u8]>)->i32{message.map_or(0,|raw|devtools_bridge::observe(&self.key,raw))}
 fn on_dev_tools_method_result(&self,_browser:Option<&mut Browser>,message_id:i32,success:i32,result:Option<&[u8]>){
  if recently_closed::method_reply(&self.shared,message_id,success==1){return;}
  if message_id==SLEEP_PROBE_ID{finish_sleep(&self.shared,&self.key,_browser,success,result);return;}
  if credential_fill::reply(&self.shared,&self.key,_browser,message_id,success,result){return;}
  if message_id!=1{return;}let mut state=self.shared.lock().unwrap();
  #[cfg(feature="fixtures")]{if state.qa_drop_target{return;}} // QA: the reply never arrives.
  state.target_results=state.target_results.saturating_add(1);
  let value=result.and_then(|raw|serde_json::from_slice::<Value>(raw).ok());
  if success!=1{state.target_failures=state.target_failures.saturating_add(1);state.last_target_error=value.as_ref().and_then(|v|v["code"].as_i64());return;}
  if let Some(id)=value.as_ref().and_then(|v|v["targetInfo"]["targetId"].as_str()){state.target=Some(id.to_string());}
 }
 fn on_dev_tools_agent_attached(&self,_browser:Option<&mut Browser>){let mut state=self.shared.lock().unwrap();state.devtools_attaches=state.devtools_attaches.saturating_add(1);}
 fn on_dev_tools_agent_detached(&self,_browser:Option<&mut Browser>){{let mut state=self.shared.lock().unwrap();state.devtools_detaches=state.devtools_detaches.saturating_add(1);}devtools_bridge::agent_detached(&self.key);}
}}
/// Sleeping a tab: a hidden tab nobody has looked at for a while gives its page's memory back. Chromium's own tab
/// discarding is not part of CEF, so the tab keeps its browser, its DevTools target and its history: `sleep` stores the
/// address and title, then loads about:blank, which ends the page (its renderer process too, unless another tab of the
/// site shares it). Showing the tab again goes back one entry, so Chromium restores the page with its scroll position
/// and plain form fields from history. Measured 2026-11-28: Ego Lite keeps every hidden page in memory (8 heavy pages
/// stayed at ~165 MB each for 4 minutes); see docs/claude/workroom.md.
/// A tab never sleeps while it is shown, held by AI or attached by an AI's DevTools session, protected, loading, has a
/// popup or credential step, was typed into since it loaded, plays media, has an edited form field or a focused
/// editable element, or sits on a POST result (going back would resubmit it).
const SLEEP_PROBE_ID:i32=7;
/// An empty page of no site. about:blank stays in the page's own renderer process, which then keeps most of its memory
/// (8 tabs: only 1.28 -> 1.16 GB); an opaque data: page makes Chromium swap processes so the old renderer can exit.
const SLEEP_URL:&str="data:text/html,";
const SLEEP_PROBE:&str="(()=>{try{const playing=[...document.querySelectorAll('video,audio')].some(m=>!m.paused&&!m.muted&&m.readyState>2);const edited=[...document.querySelectorAll('input,textarea,select')].some(e=>e.type==='checkbox'||e.type==='radio'?e.checked!==e.defaultChecked:e.tagName==='SELECT'?[...e.options].some(o=>o.selected!==o.defaultSelected):e.type!=='hidden'&&e.value!==e.defaultValue);const a=document.activeElement;const editing=!!a&&a!==document.body&&(a.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));return playing||edited||editing}catch(_){return true}})()";
fn sleep_blocked(s:&Shared)->bool{s.asleep.is_some()||!s.human||s.closed||s.closing||s.secret_protected||!s.popups.is_empty()||!s.pending_windows.is_empty()||s.credential.is_some()||s.typed||s.link_origin.is_some()}
fn web_address(u:&str)->bool{u.starts_with("https://")||u.starts_with("http://")}
/// Whether the page's own history entry carries POST data; unknown counts as yes.
fn current_entry_posts(browser:&Browser)->bool{
 let Some(host)=browser.host()else{return true};let history=Arc::new(Mutex::new(History::default()));let mut visitor=HistoryVisitor::new(history.clone());host.navigation_entries(Some(&mut visitor),1);
 let h=history.lock().unwrap();h.entries.first().is_none_or(|(_,post)|*post)
}
/// Ask the page whether it holds unsaved work; `finish_sleep` acts on the reply. Ok(false): not now.
fn start_sleep(view:&View,key:&str)->Result<bool,String>{
 let generation={let s=view.shared.lock().unwrap();
  if s.asleep.is_some(){return Ok(true);}
  if sleep_blocked(&s)||s.sleep_probe.is_some_and(|(_,at)|at.elapsed()<std::time::Duration::from_secs(10)){return Ok(false);}
  s.document_generation};
 if unsafe{atz_container_visible(view.container)}||view.browser.is_loading()!=0||devtools_bridge::in_use(key){return Ok(false);}
 let Some(frame)=view.browser.main_frame().filter(|f|f.is_valid()!=0)else{return Ok(false)};
 if !web_address(&CefString::from(&frame.url()).to_string())||current_entry_posts(&view.browser){return Ok(false);}
 let host=view.browser.host().ok_or("Browser host unavailable")?;let mut params=dictionary_value_create().ok_or("Dictionary unavailable")?;
 params.set_string(Some(&CefString::from("expression")),Some(&CefString::from(SLEEP_PROBE)));params.set_bool(Some(&CefString::from("returnByValue")),1);
 view.shared.lock().unwrap().sleep_probe=Some((generation,std::time::Instant::now()));
 if host.execute_dev_tools_method(SLEEP_PROBE_ID,Some(&CefString::from("Runtime.evaluate")),Some(&mut params))==0{view.shared.lock().unwrap().sleep_probe=None;return Ok(false);}
 Ok(false)
}
/// The probe's answer. Everything is checked again: the page may have changed hands, loaded or been shown meanwhile.
fn finish_sleep(shared:&Arc<Mutex<Shared>>,key:&str,browser:Option<&mut Browser>,success:i32,result:Option<&[u8]>){
 let idle=success==1&&result.and_then(|raw|serde_json::from_slice::<Value>(raw).ok()).is_some_and(|v|v["result"]["value"].as_bool()==Some(false));
 let mut s=shared.lock().unwrap();let Some((generation,_))=s.sleep_probe.take()else{return};
 let Some(browser)=browser else{return};
 if !idle||generation!=s.document_generation||sleep_blocked(&s)||unsafe{atz_container_visible(s.container as *mut c_void)}||browser.is_loading()!=0||devtools_bridge::in_use(key){return;}
 let Some(frame)=browser.main_frame().filter(|f|f.is_valid()!=0)else{return};let url=CefString::from(&frame.url()).to_string();
 if !web_address(&url){return;}
 s.asleep=Some((url,s.title.clone()));drop(s);
 frame.load_url(Some(&CefString::from(SLEEP_URL)));
}
/// Bring a sleeping page back. If the sleep page never committed (the page refused to leave), it simply stays awake.
fn wake(view:&View){
 let Some((url,_))=view.shared.lock().unwrap().asleep.take()else{return};
 let blank=view.browser.main_frame().is_some_and(|f|CefString::from(&f.url()).to_string()==SLEEP_URL);
 if !blank{return;}
 if view.browser.can_go_back()!=0{view.browser.go_back();view.shared.lock().unwrap().blank_ahead=true;}
 else if let Some(frame)=view.browser.main_frame(){frame.load_url(Some(&CefString::from(url.as_str())));}
}
/// After a wake the sleep page entry sits one step forward. It is not a page the person visited, so Forward skips it.
fn forward_is_sleep_blank(view:&View)->bool{
 if !view.shared.lock().unwrap().blank_ahead{return false;}
 let Some(host)=view.browser.host()else{return false};let history=Arc::new(Mutex::new(History::default()));let mut visitor=HistoryVisitor::new(history.clone());host.navigation_entries(Some(&mut visitor),0);
 let h=history.lock().unwrap();let Some(current)=h.current else{return false};
 let blank=current+1==h.total-1&&h.urls.iter().any(|(i,u)|*i==current+1&&u==SLEEP_URL);drop(h);
 if !blank{view.shared.lock().unwrap().blank_ahead=false;}blank
}
extern "C" fn pump(){
 PUMPS.fetch_add(1,Ordering::Relaxed);do_message_loop_work();
 // CEF's official external-pump sample schedules a <=33 ms safety wake-up
 // even when Chromium posts no new schedule callback. Without it an async
 // disk-profile load can stall after only three calls. Stop this fallback
 // when the engine is ready and no profile initialization/page remains active.
 let delay=RUNTIME.with(|r|{
  let Ok(mut slot)=r.try_borrow_mut() else{return Some(33)};
  if !READY.load(Ordering::SeqCst){return Some(33);}
  let runtime=slot.as_mut()?;
  recently_closed::collect_expired(runtime);
  if runtime.pending.values().any(|(_,ready,_)|!ready.load(Ordering::SeqCst))||runtime.views.values().any(|view|{let s=view.shared.lock().unwrap();!s.closed||!s.popups.is_empty()}){return Some(33);}
  runtime.recent.pump_delay()
 });
 if let Some(delay)=delay{unsafe{atz_schedule_pump(delay);}}
}
pub fn initialize(root:&Path)->Result<Engine,String>{
 let loader=library_loader::LibraryLoader::new(&std::env::current_exe().map_err(|e|e.to_string())?,false);
 if !loader.load(){return Err("Embedded Chromium framework is missing from this app bundle.".into());}
 let _=api_hash(sys::CEF_API_VERSION_LAST,0);
 std::fs::create_dir_all(root).map_err(|e|e.to_string())?;
 let root=root.canonicalize().map_err(|e|e.to_string())?;
 use std::os::unix::fs::PermissionsExt;
 std::fs::set_permissions(&root,std::fs::Permissions::from_mode(0o700)).map_err(|e|e.to_string())?;
 unsafe{atz_install_cef_protocol();atz_start_pump(pump);}
 let executable=std::env::current_exe().unwrap();let name=executable.file_name().unwrap().to_string_lossy();
 let helper=executable.parent().unwrap().parent().unwrap().join(format!("Frameworks/{name} Helper.app/Contents/MacOS/{name} Helper"));
 // Chromium may log network URLs on errors. One-time login links must never reach a persistent log.
 let settings=Settings{no_sandbox:0,external_message_pump:1,command_line_args_disabled:1,root_cache_path:CefString::from(root.to_string_lossy().as_ref()),browser_subprocess_path:CefString::from(helper.to_string_lossy().as_ref()),log_severity:LogSeverity::DISABLE,..Default::default()};
 let args=args::Args::new();let mut app=CefApp::new();
 if initialize_cef(Some(args.as_main_args()),Some(&settings),Some(&mut app),std::ptr::null_mut())!=1{
  unsafe{atz_stop_pump();}
  return Err("Chromium initialization failed.".into());
 }
 RUNTIME.with(|r|*r.borrow_mut()=Some(Runtime{root:root.to_path_buf(),views:HashMap::new(),recent:recently_closed::Cache::default(),pending:HashMap::new()}));unsafe{atz_schedule_pump(0);}Ok(Engine{loader})
}
// Avoid shadowing this module's initialize entry point.
fn initialize_cef(args:Option<&MainArgs>,settings:Option<&Settings>,app:Option<&mut App>,sandbox:*mut u8)->i32{cef::initialize(args,settings,app,sandbox)}
fn safe_id(s:&str)->bool{(8..=160).contains(&s.len())&&s.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'-'||b==b'_')}
fn safe_tab(s:&str)->bool{(1..=16).contains(&s.len())&&s.bytes().all(|b|b.is_ascii_lowercase()||b.is_ascii_digit())}
/// One Workroom's tabs are separate native views sharing its profile. Its first tab keeps the Workroom's own key, so a
/// caller that names no tab still reaches it; another tab adds its name after `~`, which no session id contains.
fn view_key(id:&str,tab:Option<&str>)->Result<String,String>{match tab{None|Some("main")=>Ok(id.to_string()),Some(t) if safe_tab(t)=>Ok(format!("{id}~{t}")),_=>Err("Invalid browser tab.".into())}}
fn tab_name(key:&str)->&str{key.split_once('~').map_or("main",|(_,t)|t)}
/// A protected page may carry one-time credentials in its path, query, fragment, title or load error.
fn protected_address(value:&str)->String{url::Url::parse(value).ok().filter(|u|matches!(u.scheme(),"https"|"http")&&u.host_str().is_some()).map(|u|format!("{}/",u.origin().ascii_serialization())).unwrap_or_default()}
const TABS_PER_WORKROOM:usize=tab_ownership::TABS_PER_WORKROOM;
const EMBEDDED_PROFILE_LIMIT: usize = 4;
const EMBEDDED_TAB_LIMIT: usize = EMBEDDED_PROFILE_LIMIT * TABS_PER_WORKROOM;
const EMBEDDED_CAPACITY: &str = "The embedded browser is at its profile or tab limit.";
/// This Workroom's own tabs, oldest first: never another Workroom's views.
fn session_tabs(runtime:&Runtime,id:&str)->Value{
 let mut mine:Vec<(&String,&View)>=runtime.views.iter().filter(|(_,v)|v.session==id).collect();mine.sort_by_key(|(_,v)|v.created);
 Value::Array(mine.into_iter().map(|(key,view)|{let s=view.shared.lock().unwrap();let url=view.browser.main_frame().map(|f|CefString::from(&f.url()).to_string()).map(|u|if s.secret_protected{protected_address(&u)}else{u});let (url,title)=match &s.asleep{Some((u,t))=>(Some(u.clone()),t.as_str()),None=>(url,s.title.as_str())};json!({"tab":tab_name(key),"asleep":s.asleep.is_some(),"title":title,"targetId":s.target,"url":url,"closed":s.closed,"closing":s.closing,"visible":unsafe{atz_container_visible(view.container)},"loading":s.asleep.is_none()&&view.browser.is_loading()!=0,"profileKey":view.profile_key,"popupCount":s.popups.len(),"human":s.human,"loginSubmit":s.login_submit.as_ref().filter(|_|!s.secret_protected).map(|(origin,seq)|json!({"origin":origin,"seq":seq})),"leaseLocked":s.lease_locked,"heldDialog":s.held_dialog.as_ref().map(|h|held_kind_name(h.kind))})}).collect())
}
fn held_kind_name(kind:tab_ownership::DialogKind)->&'static str{match kind{tab_ownership::DialogKind::Alert=>"alert",tab_ownership::DialogKind::Confirm=>"confirm",tab_ownership::DialogKind::Prompt=>"prompt",tab_ownership::DialogKind::BeforeUnload=>"beforeunload"}}
/// Every view of one Workroom (closed ones too: the rules look only at live ones), oldest first.
fn session_facts(runtime:&Runtime,id:&str)->Vec<tab_ownership::Facts<'static>>{
 let mut mine:Vec<&View>=runtime.views.values().filter(|v|v.session==id).collect();mine.sort_by_key(|v|v.created);
 mine.into_iter().map(|v|shared_facts(&v.shared.lock().unwrap(),unsafe{atz_container_visible(v.container)})).collect()
}
fn view_status(view:&View,id:&str,key:&str,tabs:Value)->Value{
 let forward=view.browser.can_go_forward()!=0&&!forward_is_sleep_blank(view);
 let shared=view.shared.lock().unwrap();let frame=view.browser.main_frame();let url=frame.as_ref().map(|f|CefString::from(&f.url()).to_string()).map(|u|if shared.secret_protected{protected_address(&u)}else{u});let url=shared.asleep.as_ref().map(|(u,_)|u.clone()).or(url);let title=shared.asleep.as_ref().map_or(shared.title.as_str(),|(_,t)|t.as_str());let mut rect=[0.;4];let mut window_rect=[0.;5];unsafe{atz_container_rect(view.container,rect.as_mut_ptr());atz_container_window_rect(view.container,window_rect.as_mut_ptr());}
 json!({"available":true,"sessionId":id,"tab":tab_name(key),"tabs":tabs,"targetId":shared.target,"human":shared.human,"closed":shared.closed,"closing":shared.closing,"url":url,"visible":unsafe{atz_container_visible(view.container)},"rect":rect,"windowRect":window_rect,"popupCount":shared.popups.len(),"notice":shared.notice,"downloads":shared.downloads,"uploads":shared.uploads,"profileKey":view.profile_key,"asleep":shared.asleep.is_some(),"loading":shared.asleep.is_none()&&view.browser.is_loading()!=0,"title":title,"canGoBack":view.browser.can_go_back()!=0,"canGoForward":forward,"progress":shared.progress,"loadError":shared.load_error,"rendererGone":shared.renderer_gone,"consoleErrors":shared.console_errors,"blockedInputs":unsafe{atz_container_blocked(view.container)},"focused":unsafe{atz_container_focused(view.container)},"readiness":{"ageMs":view.created.elapsed().as_millis(),"navigations":view.navigations,"frameValid":frame.as_ref().is_some_and(|f|f.is_valid()!=0),"targetProbes":view.target_probes,"targetSends":view.target_sends,"targetResults":shared.target_results,"targetFailures":shared.target_failures,"lastTargetError":shared.last_target_error,"devtoolsAttaches":shared.devtools_attaches,"devtoolsDetaches":shared.devtools_detaches,"pumps":PUMPS.load(Ordering::Relaxed),"schedules":SCHEDULES.load(Ordering::Relaxed)}})
}
/// Quarantine the entire shared browser profile before a secret can be obtained. It stays quarantined until closed.
fn protect_profile(runtime:&mut Runtime,key:&str,label:&str)->Result<(),String>{
 let view=runtime.views.get(key).ok_or("Open the embedded browser first")?;
 if view.window!=label{return Err("This browser belongs to another Workroom window.".into());}
 let profile=view.profile_key.clone();
 if runtime.pending.values().any(|(_,_,p)|*p==profile){return Err("Browser profile is still preparing.".into());}
 let keys:Vec<String>=runtime.views.iter().filter(|(_,v)|v.profile_key==profile&&!view_done(v)).map(|(k,_)|k.clone()).collect();
 if keys.is_empty(){return Err("Browser unavailable.".into());}
 // N7: quarantining the profile would cut an AI off another view of it (a lent tab, or another Workroom sharing the
 // profile). The frame model's own AI-held tabs are quarantined as before.
 let session=view.session.clone();
 let others:Vec<tab_ownership::Other>=keys.iter().filter(|k|k.as_str()!=key).map(|k|{let v=&runtime.views[k];tab_ownership::Other{facts:shared_facts(&v.shared.lock().unwrap(),false),same_workroom:v.session==session}}).collect();
 if let Some(code)=tab_ownership::protect_refusal(&others){return Err(code.into());}
 if keys.iter().any(|k|{let s=runtime.views[k].shared.lock().unwrap();s.closed||s.closing||!s.popups.is_empty()||!s.pending_windows.is_empty()}){return Err("Close login popups before protecting this browser.".into());}
 recently_closed::discard_profile(runtime,&profile);
 for k in &keys{let mut s=runtime.views[k].shared.lock().unwrap();s.secret_protected=true;s.title.clear();s.load_error=None;drop(s);devtools_bridge::protect(k);}
 Ok(())
}
/// Lift a protected profile (2026-12-01, Workroom sign-in): only while the person holds the page, no secret is being typed and
/// no popup is open. The caller has just checked that no password field holds a value and that no field or text of the page
/// holds the filled password (`credential_fill::begin_clear_check`). The kept password is dropped (zeroized) here.
fn unprotect_profile(runtime:&Runtime,key:&str,label:&str)->Result<(),&'static str>{
 let view=runtime.views.get(key).filter(|v|v.window==label).ok_or("unavailable")?;
 let profile=view.profile_key.clone();
 let keys:Vec<String>=runtime.views.iter().filter(|(_,v)|v.profile_key==profile&&!view_done(v)).map(|(k,_)|k.clone()).collect();
 if keys.iter().any(|k|{let s=runtime.views[k].shared.lock().unwrap();!s.human||s.closing||s.credential.is_some()||!s.popups.is_empty()||!s.pending_windows.is_empty()}){return Err("human-turn");}
 for k in &keys{let mut s=runtime.views[k].shared.lock().unwrap();s.secret_protected=false;s.sign_in_secret=None;drop(s);devtools_bridge::unprotect(k);}
 Ok(())
}
fn profile_protection_ready(runtime:&Runtime,key:&str,label:&str)->bool{
 let Some(view)=runtime.views.get(key).filter(|v|v.window==label) else{return false};
 let mut views=runtime.views.iter().filter(|(_,v)|v.profile_key==view.profile_key&&!view_done(v)).peekable();
 views.peek().is_some()&&views.all(|(k,v)|v.shared.lock().unwrap().secret_protected&&devtools_bridge::protection_ready(k))
}
/// `tab` names one view of the Workroom (`main` when omitted). Without a tab, lock/unlock/close-popups/close/hide act on
/// every tab of the Workroom (the frame model: AI ownership and closing cover the whole Workroom, except a lent tab) and
/// `tabs` lists them. With a tab, lock/unlock lend or give back that one tab (「탭 빌려주기」).
pub fn action(window:*mut c_void,label:&str,id:&str,op:&str,url:Option<&str>,rect:Option<[f64;4]>,profile_key:Option<&str>,tab:Option<&str>)->Result<Value,String>{
 action_inner(window,label,id,op,url,rect,profile_key,tab,Origin::Tauri)
}

#[cfg(test)]
#[test]
fn browser_inventory_before_initialization_returns_no_tabs() {
    let window = std::ptr::null_mut();
    let id = "qa-cold-workroom";
    assert_eq!(
        action(window, "main", id, "tabs", None, None, None, None).unwrap(),
        json!({"available": true, "sessionId": id, "tabs": []})
    );
    assert_eq!(
        action(window, "main", id, "focus", None, None, None, None).unwrap_err(),
        "Open the embedded browser first"
    );
}

#[cfg(test)]
#[test]
fn releasing_a_profile_before_the_engine_started_holds_nothing() {
    // No engine yet: nothing holds any profile's folder. A key that is not a profile key is refused, never "released".
    assert_eq!(release_profile("hub-profile-0123456789abcdef0123456789abcdef"), json!({"released": true, "views": 0}));
    assert_eq!(release_profile("../escape"), json!({"released": false, "reason": "invalid"}));
}

#[cfg(test)]
#[test]
fn a_profile_still_open_or_being_prepared_is_not_released() {
    // 2026-12-12 second review: a context another window is preparing for the profile keeps it (it used to be dropped).
    assert_eq!(release_answer(0, 0), json!({"released": true, "views": 0}));
    assert_eq!(release_answer(1, 0), json!({"released": false, "views": 1}));
    assert_eq!(release_answer(0, 1), json!({"released": false, "views": 0, "reason": "preparing"}));
    assert_eq!(release_answer(2, 1), json!({"released": false, "views": 2, "reason": "preparing"}));
}

/// Who asks: the Tauri command (the person's panel), or the AI link's own open (with its lease anchor) or close.
#[derive(Clone,Copy,PartialEq,Debug)]
enum Origin<'a>{Tauri,AgentOpen{anchor:Option<&'a str>},AgentClose}
#[allow(clippy::too_many_arguments)]
fn action_inner(window:*mut c_void,label:&str,id:&str,op:&str,url:Option<&str>,rect:Option<[f64;4]>,profile_key:Option<&str>,tab:Option<&str>,origin:Origin)->Result<Value,String>{
 if !safe_id(id){return Err("Invalid Workroom session.".into());}
 let profile_key=profile_key.unwrap_or(id);if !safe_id(profile_key){return Err("Invalid browser profile key.".into());}
 let key=view_key(id,tab)?;
 RUNTIME.with(|slot|{let mut slot=slot.borrow_mut();let Some(runtime)=slot.as_mut() else{
   if op=="tabs"&&tab.is_none(){return Ok(json!({"available":true,"sessionId":id,"tabs":[]}));}
   return Err("Open the embedded browser first".into());
  };
  if op=="open"{runtime.views.retain(|_,view|{let state=view.shared.lock().unwrap();let done=state.closed&&state.popups.is_empty()&&state.pending_windows.is_empty();drop(state);if done{unsafe{atz_release_container(view.container);}}!done});}
  if op=="reopen-recent"{
   if origin!=Origin::Tauri||tab.is_none()||personal_space::personal_space_profile(id).is_some_and(|profile|profile!=profile_key){return Err("Invalid browser tab.".into());}
   return recently_closed::reopen(runtime,window,label,id,profile_key,tab.unwrap());
  }
  if op=="close-recent"&&origin==Origin::Tauri&&tab.is_some(){
   if let Some(status)=recently_closed::park(runtime,label,&key){return Ok(status);}
  }
  let op=if op=="close-recent"&&origin==Origin::Tauri&&tab.is_some(){"close"}else{op};
  #[cfg(feature="fixtures")]
  if op=="qa-recent-audio"{return Ok(json!({"muted":recently_closed::qa_audio_muted(runtime,label,&key)}));}
  // N6: an AI tab is created only through the AI link; the panel may still reach one that exists (a folded AI tab).
  if op=="open"&&origin==Origin::Tauri&&!tab_ownership::tauri_open_allowed(agent_tab(&key),runtime.views.contains_key(&key)){return Err(tab_ownership::OPEN_AI_TAB.into());}
  if tab.is_none()&&matches!(op,"tabs"|"lock"|"unlock"|"close-popups"|"close"|"hide"){
   // A page another window holds refuses this one; one that is gone (closed, no popup left) belongs to no window any more.
   if runtime.views.values().any(|v|v.session==id&&v.window!=label&&!view_done(v)){return Err("This browser belongs to another Workroom window.".into());}
   let mine:Vec<String>=runtime.views.iter().filter(|(_,v)|v.session==id&&v.window==label).map(|(k,_)|k.clone()).collect();
   if op=="tabs"{return Ok(json!({"available":true,"sessionId":id,"tabs":session_tabs(runtime,id)}));}
   if mine.is_empty(){
    if op=="close"&&recently_closed::discard_session(runtime,label,id){return Ok(json!({"available":true,"sessionId":id,"tabs":[],"closed":true}));}
    return Err("Open the embedded browser first".into());
   }
   // A login popup in any tab keeps the whole Workroom with the person.
   if op=="lock"&&mine.iter().any(|k|{let s=runtime.views[k].shared.lock().unwrap();!s.closed&&(!s.popups.is_empty()||!s.pending_windows.is_empty()||s.secret_protected)}){return Err(tab_ownership::LOCK_POPUP.into());}
   // Closing the browser while a tab is lent would end that AI's lease behind its back: take it back first.
   if op=="close"&&!tab_ownership::tabless_close_allowed(mine.iter().any(|k|{let s=runtime.views[k].shared.lock().unwrap();!s.closed&&!s.closing&&s.lease_locked})){return Err(tab_ownership::CLOSE_LEASED.into());}
   if op=="close"{recently_closed::discard_session(runtime,label,id);}
   for k in &mine{let view=&runtime.views[k];
    // A tab already closed or closing is not closed again.
    if op=="close"&&{let s=view.shared.lock().unwrap();s.closed||s.closing}{continue;}
    // A lent tab is given back only by its own unlock{tab} (B2); the tabless lock does not lend it twice either.
    if matches!(op,"lock"|"unlock")&&!tab_ownership::tabless_touches(&shared_facts(&view.shared.lock().unwrap(),false)){continue;}
    match op{
    "lock"=>{wake(view);view.shared.lock().unwrap().human=false;unsafe{atz_container_input(view.container,false);}},
    "unlock"=>{{let mut state=view.shared.lock().unwrap();state.human=true;state.notice=None;state.approved_downloads.clear();}release_alert(&view.shared);unsafe{atz_container_input(view.container,true);}present_or_answer_held(view);},
    "close-popups"=>{let popups:Vec<_>=view.shared.lock().unwrap().popups.values().cloned().collect();for popup in popups{if let Some(host)=popup.host(){host.close_browser(1);}}},
    "close"=>{cancel_held(&view.shared);let popups:Vec<_>={let mut state=view.shared.lock().unwrap();state.closing=true;state.popups.values().cloned().collect()};for popup in popups{if let Some(host)=popup.host(){host.close_browser(1);}}if let Some(host)=view.browser.host(){host.close_browser(1);}unsafe{atz_container_hidden(view.container,true);}},
    _=>unsafe{atz_container_hidden(view.container,true);},
   }}
   let tabs=session_tabs(runtime,id);let first=runtime.views.get(&key).map(|_|key.clone()).unwrap_or_else(||mine[0].clone());
   return Ok(view_status(&runtime.views[&first],id,&first,tabs));
  }
  // N2: lend or give back exactly this tab. A lent tab is `!human && lease_locked`; giving it back makes it the person's
  // unless the Workroom is still locked whole (the frame model), and shows a question it held (H1).
  if tab.is_some()&&matches!(op,"lock"|"unlock"){
   let view=runtime.views.get(&key).ok_or("Open the embedded browser first")?;if view.window!=label{return Err("This browser belongs to another Workroom window.".into());}
   if op=="lock"{
    if let Some(refusal)=tab_ownership::tab_lock_refusal(&shared_facts(&view.shared.lock().unwrap(),false)){return Err(refusal.into());}
    wake(view);
    {let mut s=view.shared.lock().unwrap();let anchor=s.target.clone();let f=tab_ownership::lock_tab(shared_facts(&s,false),None);s.human=f.human;s.lease_locked=f.lease_locked;s.lease_anchor=anchor;}
    unsafe{atz_container_input(view.container,false);}
   }else{
    {let mut s=view.shared.lock().unwrap();s.lease_locked=false;s.lease_anchor=None;}
    // Whether the rest of the Workroom is locked whole (this view, still `!human` here, does not count itself).
    let others:Vec<tab_ownership::Facts>=runtime.views.iter().filter(|(k,v)|v.session==id&&k.as_str()!=key).map(|(_,v)|shared_facts(&v.shared.lock().unwrap(),false)).collect();
    let whole=tab_ownership::whole_locked(&others);
    let human=tab_ownership::unlock_tab(shared_facts(&view.shared.lock().unwrap(),false),whole).human;
    if human{{let mut s=view.shared.lock().unwrap();s.human=true;s.notice=None;s.approved_downloads.clear();}release_alert(&view.shared);unsafe{atz_container_input(view.container,true);}}
    present_or_answer_held(view);
   }
   let tabs=session_tabs(runtime,id);return Ok(view_status(view,id,&key,tabs));
  }
  #[cfg(feature="fixtures")]
  if op=="qa-window-count"{return Ok(json!({"windows":unsafe{atz_qa_window_count()}}));}
  #[cfg(feature="fixtures")]
  if op=="qa-protect"{protect_profile(runtime,&key,label)?;return Ok(json!({"protected":true}));}
  #[cfg(feature="fixtures")]
  if op=="qa-protect-status"{return Ok(json!({"ready":profile_protection_ready(runtime,&key,label)}));}
  #[cfg(feature="fixtures")]
  if op=="qa-native-fill"{
   let origin=url.filter(|s|s.starts_with("http://127.0.0.1:")&&s.len()<100).ok_or("Invalid fixture origin")?;
   let rx=credential_fill::start_profile(runtime,&key,label,origin,"AtzFixture123".to_string(),credential_fill::Kind::Password,std::time::Instant::now()+std::time::Duration::from_secs(10),true).map_err(str::to_string)?;
   let mut s=runtime.views[&key].shared.lock().unwrap();s.qa_fill_rx=Some(rx);s.qa_fill_state=Some("waiting");return Ok(json!({"started":true}));
  }
  // Workroom sign-in (2026-12-01) against an injected fixture credential: never the keychain. The values are fixed test strings.
  #[cfg(feature="fixtures")]
  if op=="qa-signin-fill"{
   let origin=url.filter(|s|s.starts_with("http://127.0.0.1:")&&s.len()<100).ok_or("Invalid fixture origin")?;
   let rx=credential_fill::sign_in_profile(runtime,&key,label,origin,"qa-user@example.test".to_string(),"AtzFixture123".to_string(),std::time::Instant::now()+std::time::Duration::from_secs(10),true).map_err(str::to_string)?;
   let mut s=runtime.views[&key].shared.lock().unwrap();s.qa_fill_rx=Some(rx);s.qa_fill_state=Some("waiting");return Ok(json!({"started":true}));
  }
  #[cfg(feature="fixtures")]
  if op=="qa-signin-clear"{
   let rx=credential_fill::clear_profile(runtime,&key,label,std::time::Instant::now()+std::time::Duration::from_secs(10),true).map_err(str::to_string)?;
   let mut s=runtime.views[&key].shared.lock().unwrap();s.qa_fill_rx=Some(rx);s.qa_fill_state=Some("waiting");return Ok(json!({"started":true}));
  }
  #[cfg(feature="fixtures")]
  if op=="qa-signin-release"{unprotect_profile(runtime,&key,label).map_err(str::to_string)?;return Ok(json!({"released":true}));}
  #[cfg(feature="fixtures")]
  if op=="qa-native-link"||op=="qa-native-link-redirect"{
   let origin=url.filter(|s|s.starts_with("http://127.0.0.1:")&&s.len()<100).ok_or("Invalid fixture origin")?;
   let path=if op=="qa-native-link"{"qa-vault-link"}else{"qa-vault-redirect"};
   let link=zeroize::Zeroizing::new(format!("{origin}/{path}?token=ATZ-LINK-SECRET-246810#ATZ-LINK-SECRET-246810"));
   credential_fill::open_link_profile(runtime,&key,label,origin,link,std::time::Instant::now()+std::time::Duration::from_secs(10),true).map_err(str::to_string)?;
   return Ok(json!({"started":true}));
  }
  #[cfg(feature="fixtures")]
  if op=="qa-link-arrived"{
   let arrived=runtime.views.get(&key).and_then(|v|v.browser.main_frame()).is_some_and(|f|CefString::from(&f.url()).to_string().contains("/qa-vault-link?token=ATZ-LINK-SECRET-246810"));
   return Ok(json!({"arrived":arrived}));
  }
  if op=="open"&&runtime.views.get(&key).is_some_and(|view|view.window==label&&view.shared.lock().unwrap().closing){
   return Ok(json!({"available":true,"preparing":true,"phase":"profile"}));
  }
  if op=="open"&&!runtime.views.contains_key(&key){
   if runtime.views.values().any(|v|{let s=v.shared.lock().unwrap();v.profile_key==profile_key&&s.secret_protected&&!s.closed}){return Err("Close the protected browser before opening another tab.".into());}
   // The idle engine has no safety timer. A new profile admission wakes it explicitly.
   unsafe{atz_schedule_pump(0);}
   if !READY.load(Ordering::SeqCst){return Ok(json!({"available":true,"preparing":true,"phase":"engine","pumps":PUMPS.load(Ordering::Relaxed),"schedules":SCHEDULES.load(Ordering::Relaxed)}));}
   if recently_closed::make_space(runtime,&key){return Ok(json!({"available":true,"preparing":true,"phase":"profile"}));}
   if runtime.views.len() >= EMBEDDED_TAB_LIMIT { return Err(EMBEDDED_CAPACITY.into()); }
   // A live tab of this Workroom lends its profile to a new tab; one still closing does not.
   let sibling=runtime.views.values().filter(|v|v.session==id&&{let s=v.shared.lock().unwrap();!s.closed&&!s.closing}).min_by_key(|v|v.created);
   let personal = |session: &str| {
    session == "agentstoz-browser-hub" || personal_space::personal_space_profile(session).is_some()
   };
   let shared_profile = if personal(id) {
    runtime.views.values().find(|view| personal(&view.session) && view.profile_key == profile_key && !view_done(view))
   } else {None};
   if let Some(sibling)=sibling{
    if sibling.window!=label{return Err("This browser belongs to another Workroom window.".into());}
    if sibling.profile_key!=profile_key{return Err("Close the current browser before restoring another profile.".into());}
    if runtime.views.values().filter(|v|v.session==id&&!v.shared.lock().unwrap().closed).count()>=TABS_PER_WORKROOM{return Err("This Workroom already has 16 tabs.".into());}
   }else{
    // Spaces sharing a profile also share its Chromium context. Cap distinct contexts and total tabs separately.
    let profiles: std::collections::HashSet<&str> = runtime.views.values().map(|view| view.profile_key.as_str())
     .chain(runtime.pending.values().map(|(_, _, key)| key.as_str())).collect();
    if profiles.len() >= EMBEDDED_PROFILE_LIMIT && !profiles.contains(profile_key) {
     return Err(EMBEDDED_CAPACITY.into());
    }
    // A context per Workroom; never borrow the user's Chrome profile directory or cookies.
    if runtime.views.iter().any(|(_,view)|view.session!=id&&view.profile_key==profile_key&&!view.shared.lock().unwrap().closed&&!(personal(id)&&personal(&view.session))){return Err("This saved browser profile is already open in another Workroom.".into());}
    if let Some((other,_))=runtime.pending.iter().find(|(other,(_,_,key))|other.as_str()!=id&&key==profile_key){
     if !(personal(id)&&personal(other)){return Err("This saved browser profile is preparing in another Workroom.".into());}
     if shared_profile.is_none(){return Ok(json!({"available":true,"preparing":true,"phase":"profile","sessionId":id}));}
    }
   }
   let shared_context=sibling.or(shared_profile).map(|v|v.context.clone());
   let mut context=if let Some(context)=shared_context{context}else{
    let cache=runtime.root.join(profile_key);std::fs::create_dir_all(&cache).map_err(|e|e.to_string())?;
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&cache,std::fs::Permissions::from_mode(0o700)).map_err(|e|e.to_string())?;
    // One admission per Workroom: a newer request for another profile replaces one an ended request left preparing.
    if runtime.pending.get(id).is_some_and(|(_,_,key)|key!=profile_key){runtime.pending.remove(id);}
    if !runtime.pending.contains_key(id){
     let ready=Arc::new(AtomicBool::new(false));let mut handler=ProfileReady::new(ready.clone());
     let context=request_context_create_context(Some(&RequestContextSettings{cache_path:CefString::from(cache.to_string_lossy().as_ref()),persist_session_cookies:1,..Default::default()}),Some(&mut handler)).ok_or("Browser profile unavailable")?;
     runtime.pending.insert(id.to_string(),(context,ready,profile_key.to_string()));
    }
    if !runtime.pending[id].1.load(Ordering::SeqCst){return Ok(json!({"available":true,"preparing":true,"phase":"profile","sessionId":id,"tab":tab_name(&key),"pumps":PUMPS.load(Ordering::Relaxed),"schedules":SCHEDULES.load(Ordering::Relaxed)}));}
    runtime.pending.remove(id).unwrap().0
   };
   let container=unsafe{atz_create_container(window,0.,0.,1.,1.)};unsafe{atz_container_hidden(container,true);}
   let info=WindowInfo{runtime_style:RuntimeStyle::ALLOY,..Default::default()}.set_as_child(container,&Rect{x:0,y:0,width:1,height:1});
   // N3: a person's new tab is the person's unless the Workroom is locked whole (derived from its live views, so lock →
   // close → open gives a human tab). An `ai<n>` tab is born locked, and lent when opened with a lease anchor.
   let lease_anchor=match origin{Origin::AgentOpen{anchor}=>anchor.map(str::to_string),_=>None};
   let (human,lease_locked)=tab_ownership::new_tab_state(agent_tab(&key),tab_ownership::whole_locked(&session_facts(runtime,id)),lease_anchor.is_some());
   let shared=Arc::new(Mutex::new(Shared{session:id.to_string(),tab:tab_name(&key).to_string(),human,lease_locked,lease_anchor,container:container as usize,..Default::default()}));let mut client=PageClient::new(shared.clone(),0);if !human{unsafe{atz_container_input(container,false);}}
   // QA only: the first view of the named Workroom never hears its target replies.
   #[cfg(feature="fixtures")]{if std::env::var("ATZ_QA_DROP_TARGET_SESSION").is_ok_and(|session|session==id)&&!QA_DROP_USED.swap(true,Ordering::SeqCst){shared.lock().unwrap().qa_drop_target=true;}}
   let Some(browser)=browser_host_create_browser_sync(Some(&info),Some(&mut client),Some(&CefString::from("about:blank")),Some(&BrowserSettings::default()),None,Some(&mut context))else{unsafe{atz_release_container(container);}return Err("Browser creation failed".into());};
   // The new CEF child was inserted into a hidden container. Announce that first hide once.
   unsafe{atz_container_announce_initial_hidden(container);}
   let host=browser.host().ok_or("Browser host unavailable")?;let mut observer=TargetObserver::new(shared.clone(),key.clone());let registration=host.add_dev_tools_message_observer(Some(&mut observer)).ok_or("Browser observer unavailable")?;
   runtime.views.insert(key.clone(),View{browser,container,context,registration,shared,window:label.to_string(),session:id.to_string(),profile_key:profile_key.to_string(),target_probes:0,target_sends:0,last_target_probe:None,created:std::time::Instant::now(),navigations:0});
  }
  let mut closed_page=None;
  {
  let view=runtime.views.get_mut(&key).ok_or("Open the embedded browser first")?;if view.window!=label{return Err("This browser belongs to another Workroom window.".into());}
  if op=="open"&&view.profile_key!=profile_key{return Err("Close the current browser before restoring another profile.".into());}
  // A cold renderer can lose the first discovery reply. Probe only this exact
  // browser, at most16times and no faster than twice a second. Never replay a
  // navigation or borrow another target from the browser-wide target list.
  // Only a human's explicit retry re-arms one more bounded round, and only while
  // the target is still unknown. Each tab has its own probe budget.
  if op=="retarget"&&view.shared.lock().unwrap().target.is_none(){view.target_probes=0;view.last_target_probe=None;}
  if matches!(op,"open"|"status"|"retarget"){probe_target(view);}
  // A sleeping tab wakes when it is shown or asked to navigate; the navigation itself waits for the page to return.
  if view.shared.lock().unwrap().asleep.is_some()&&matches!(op,"frame"|"back"|"forward"|"reload"|"navigate"|"retarget"){wake(view);if op!="frame"{let tabs=session_tabs(runtime,id);return Ok(view_status(&runtime.views[&key],id,&key,tabs));}}
  match op{
   "open"|"status"|"retarget"=>{},
   "sleep"=>{start_sleep(view,&key)?;},
   #[cfg(feature="fixtures")]
   "qa-forget-target"=>{view.shared.lock().unwrap().target=None;},
   #[cfg(feature="fixtures")]
   "qa-keep-target-replies"=>{view.shared.lock().unwrap().qa_drop_target=false;},
   #[cfg(feature="fixtures")]
   "qa-tab-audio"|"qa-tab-mute"=>{
    let host=view.browser.host().ok_or("Browser host unavailable")?;
    if op=="qa-tab-mute"{host.set_audio_muted(1);}
    return Ok(json!({"muted":host.is_audio_muted()!=0}));
   },
   "qa-frame-id"=>{let frame=view.browser.main_frame().ok_or("Frame unavailable")?;return Ok(json!({"frame":CefString::from(&frame.identifier()).to_string()}));},
   #[cfg(feature="fixtures")]
   "qa-credential-environment"=>{return Ok(json!({"allowed":unsafe{atz_credential_environment(view.container)},"failures":unsafe{atz_qa_credential_environment_failures(view.container)}}));},
   #[cfg(feature="fixtures")]
   "qa-native-fill-status"=>{let mut s=view.shared.lock().unwrap();if let Some(outcome)=s.qa_fill_rx.as_ref().and_then(|r|r.try_recv().ok()){s.qa_fill_state=Some(match outcome{credential_fill::Outcome::Filled=>"filled",credential_fill::Outcome::Refused=>"refused",credential_fill::Outcome::Unknown=>"unknown"});s.qa_fill_rx=None;}return Ok(json!({"state":s.qa_fill_state}));},
   "frame"=>{let r=rect.ok_or("Browser rectangle required")?;if r.iter().any(|n|!n.is_finite()||*n<0.||*n>20000.){return Err("Invalid browser rectangle".into());}unsafe{if !atz_container_frame(view.container,r[0],r[1],r[2],r[3]){return Err("Trusted Workroom viewport unavailable.".into());}atz_container_hidden(view.container,false);}present_or_answer_held(view);},
   "hide"=>unsafe{atz_container_hidden(view.container,true);},
   "back"|"forward"|"reload"|"stop"=>{
    {let s=view.shared.lock().unwrap();if !s.human{return Err("Take control before navigating.".into());}if s.closed||s.closing{return Err("Browser is closing.".into());}}
    if op=="forward"&&forward_is_sleep_blank(view){}else if op=="stop"{view.browser.stop_load();}else if !(op=="back"&&view.browser.can_go_back()==0||op=="forward"&&view.browser.can_go_forward()==0){safe_history(&view.browser,op)?;match op{"back"=>view.browser.go_back(),"forward"=>view.browser.go_forward(),_=>view.browser.reload()};view.navigations=view.navigations.saturating_add(1);}
   },
   #[cfg(feature="fixtures")]
   "qa-focus"=>{unsafe{atz_qa_input(view.container,3);}if let Some(host)=view.browser.host(){host.set_focus(1);}},
   // Fixture only: never accepts caller text or accesses the Keychain. This measures whether CEF character
   // events reach a focused password element; it does not grant or implement credential filling.
   #[cfg(feature="fixtures")]
   "qa-password-characters"=>{let host=view.browser.host().ok_or("Browser host unavailable")?;for c in "AtzFixture123".encode_utf16(){
    for kind in [KeyEventType::RAWKEYDOWN,KeyEventType::CHAR,KeyEventType::KEYUP]{
     let event=KeyEvent{type_:kind,windows_key_code:c as i32,character:c,unmodified_character:c,focus_on_editable_field:1,..Default::default()};
     host.send_key_event(Some(&event));
    }
   }},
   #[cfg(feature="fixtures")]
   "qa-password-appkit"=>unsafe{atz_qa_password_keys(view.container);},
   #[cfg(feature="fixtures")]
   "qa-password-one"=>unsafe{atz_qa_password_one(view.container);},
   // Private native experiment only; never forwards caller-supplied text or uses the Keychain.
   #[cfg(feature="fixtures")]
   "qa-password-insert-text"=>{let host=view.browser.host().ok_or("Browser host unavailable")?;let mut params=dictionary_value_create().ok_or("Dictionary unavailable")?;params.set_string(Some(&CefString::from("text")),Some(&CefString::from("AtzFixture123")));if host.execute_dev_tools_method(0,Some(&CefString::from("Input.insertText")),Some(&mut params))==0{return Err("Fixture input unavailable".into());}},
   #[cfg(feature="fixtures")]
   "qa-dialog-cancel"=>{return Ok(json!({"answered":unsafe{atz_qa_dialog_cancel()}}));},
   #[cfg(feature="fixtures")]
   "qa-click"|"qa-scroll"|"qa-shortcut"|"qa-shortcut-korean"|"qa-shortcut-caps"|"qa-shortcut-reopen"=>unsafe{atz_qa_input(view.container,match op{"qa-click"=>0,"qa-scroll"=>1,"qa-shortcut-korean"=>4,"qa-shortcut-caps"=>5,"qa-shortcut-reopen"=>13,_=>2});},
   #[cfg(feature="fixtures")]
   "qa-popup-geometry"=>{let s=view.shared.lock().unwrap();let popup=POPUP_BROWSERS.with(|map|map.borrow().iter().find(|(_,b)|s.popups.contains_key(&b.identifier())).map(|(w,_)|*w));let mut geometry=[0.;14];if let Some(w)=popup{unsafe{atz_popup_geometry(w as *mut c_void,geometry.as_mut_ptr());}}return Ok(json!({"geometry":geometry}));},
   "navigate"=>{if !view.shared.lock().unwrap().human{return Err("Take control before navigating.".into());}let url=url.ok_or("URL required")?;if url.len()>4096||!(url.starts_with("http://")||url.starts_with("https://")){return Err("HTTP(S) URL required".into());}let Some(frame)=view.browser.main_frame().filter(|frame|frame.is_valid()!=0)else{return Ok(json!({"available":true,"preparing":true,"phase":"renderer"}));};frame.load_url(Some(&CefString::from(url)));view.navigations=view.navigations.saturating_add(1);},
   "close-popups"=>{let popups:Vec<_>=view.shared.lock().unwrap().popups.values().cloned().collect();for popup in popups{if let Some(host)=popup.host(){host.close_browser(1);}}},
   "close"=>{
    // B3: an AI-held tab closes only through the AI link's own close; the person takes it back first.
    if !tab_ownership::tab_close_allowed(&shared_facts(&view.shared.lock().unwrap(),false),origin==Origin::AgentClose){return Err(tab_ownership::CLOSE_AI_TAB.into());}
    // Capture the committed page before CEF disposes its main frame. The frontend's last tab poll can still show about:blank.
    if origin==Origin::Tauri&&tab.is_some()&&!agent_tab(&key){
     let s=view.shared.lock().unwrap();
     if !s.closed&&!s.closing&&!s.secret_protected{
      let url=s.asleep.as_ref().map(|(url,_)|url.clone()).or_else(||view.browser.main_frame().map(|f|CefString::from(&f.url()).to_string()));
      let title=s.asleep.as_ref().map_or(s.title.as_str(),|(_,title)|title.as_str());
      closed_page=Some(json!({"url":url,"title":title}));
     }
    }
    cancel_held(&view.shared);
    let popups:Vec<_>={let mut state=view.shared.lock().unwrap();state.closing=true;state.popups.values().cloned().collect()};for popup in popups{if let Some(host)=popup.host(){host.close_browser(1);}}if let Some(host)=view.browser.host(){host.close_browser(1);}unsafe{atz_container_hidden(view.container,true);}},
   _=>return Err("Unknown native browser operation".into())
  }
  }
  let tabs=session_tabs(runtime,id);let mut status=view_status(&runtime.views[&key],id,&key,tabs);
  if let Some(page)=closed_page{status["closedPage"]=page;}
  Ok(status)
 })
}
/// One bounded target discovery probe of this exact view (at most 16, no faster than twice a second), only while its
/// target is unknown. See the comment in `action`.
fn probe_target(view:&mut View){
 let discover=view.target_probes<16&&view.last_target_probe.map_or(true,|last|last.elapsed()>=std::time::Duration::from_millis(500))&&{let s=view.shared.lock().unwrap();s.target.is_none()&&!s.closed&&!s.closing};
 if discover{view.target_probes+=1;view.last_target_probe=Some(std::time::Instant::now());if let Some(host)=view.browser.host(){if host.send_dev_tools_message(Some(br#"{"id":1,"method":"Target.getTargetInfo"}"#))!=0{view.target_sends+=1;}}}
}
/// The sidecar's `list` over the private link also probes this Workroom's views whose target is still unknown: an AI
/// background tab (F11) is never shown, so no panel `status` call would ever discover its target.
pub(crate) fn probe_targets(workroom:&str){RUNTIME.with(|slot|{let Ok(mut slot)=slot.try_borrow_mut() else{return};let Some(runtime)=slot.as_mut() else{return};for view in runtime.views.values_mut().filter(|v|v.session==workroom){probe_target(view);}});}
/// AI background tabs (F11, 2026-11-30). Named `ai<n>`: the panel names the person's tabs `main` and `t…`, so the tab name
/// alone says who opened it, in native and in the panel's tab strip.
/// Refusal codes of the private link (devtools_bridge `refused`, the sidecar's NATIVE_REFUSALS), never shown to a person.
mod link_refusal{pub const ENGINE_UNAVAILABLE:&str="engine-unavailable";pub const NOT_AGENT_TAB:&str="not-agent-tab";pub const NOT_HELD:&str="not-held";pub const OPEN_REFUSED:&str="open-refused";pub const TAB_LIMIT:&str="tab-limit";pub const VIEW_CLOSED:&str="view-closed";pub const VIEW_NOT_FOUND:&str="view-not-found";}
pub(crate) fn agent_tab(key:&str)->bool{let t=tab_name(key);t.len()>2&&t.starts_with("ai")&&t[2..].bytes().all(|b|b.is_ascii_digit())}
/// A hidden tab the AI opens for itself, asked only over the private DevTools link, at about:blank; it is never framed, so
/// it neither shows nor takes focus (`Focus` refuses focus while the AI holds). Login popups, a protected profile or a
/// full Workroom refuse it.
/// - Without an anchor (the frame model): only while the AI holds every tab of this Workroom (the native lock); it opens
///   beside the Workroom's first live tab, in that tab's window and profile, and starts locked like its siblings.
/// - With an anchor (a lent tab's own target, 「탭 빌려주기」): only while that tab is lent and open; the person's other
///   tabs do not matter. It opens in the anchor's window and is lent with the same anchor (A1: a closed anchor refuses).
/// Only AI-held `ai<n>` tabs count toward the AI's 4 (a folded one is the person's).
pub(crate) fn agent_open(workroom:&str,anchor:Option<&str>)->Result<String,&'static str>{
 let (window,label,profile,tab)=RUNTIME.with(|slot|{
  let Ok(slot)=slot.try_borrow() else{return Err(link_refusal::ENGINE_UNAVAILABLE)};let Some(runtime)=slot.as_ref() else{return Err(link_refusal::ENGINE_UNAVAILABLE)};
  let mine:Vec<(&String,&View)>=runtime.views.iter().filter(|(_,v)|v.session==workroom).collect();
  let live:Vec<&(&String,&View)>=mine.iter().filter(|(_,v)|{let s=v.shared.lock().unwrap();!s.closed&&!s.closing}).collect();
  let facts:Vec<tab_ownership::Facts>=mine.iter().map(|(_,v)|shared_facts(&v.shared.lock().unwrap(),false)).collect();
  let anchor_view=match anchor{
   Some(a)=>Some(mine.iter().find(|(_,v)|v.shared.lock().unwrap().target.as_deref()==Some(a)).ok_or(link_refusal::VIEW_NOT_FOUND)?),
   None=>None,
  };
  let anchor_facts=anchor_view.map(|(_,v)|shared_facts(&v.shared.lock().unwrap(),false));
  tab_ownership::agent_open_check(anchor_facts.as_ref(),&facts)?;
  let host=match anchor_view{Some((_,v))=>*v,None=>live.iter().min_by_key(|(_,v)|v.created).map(|(_,v)|*v).ok_or(link_refusal::VIEW_NOT_FOUND)?};
  let tab=(1..=64).map(|n|format!("ai{n}")).find(|t|view_key(workroom,Some(t)).is_ok_and(|k|!runtime.views.contains_key(&k))).ok_or(link_refusal::TAB_LIMIT)?;
  let window=unsafe{atz_container_window(host.container)};if window.is_null(){return Err(link_refusal::VIEW_NOT_FOUND);}
  Ok((window as usize,host.window.clone(),host.profile_key.clone(),tab))
 })?;
 let status=action_inner(window as *mut c_void,&label,workroom,"open",None,None,Some(&profile),Some(&tab),Origin::AgentOpen{anchor}).map_err(|_|link_refusal::OPEN_REFUSED)?;
 if status["preparing"]==true{return Err(link_refusal::OPEN_REFUSED);}
 Ok(tab)
}
/// Closes one AI background tab, named by its target: never a tab the person opened. An anchored close (a lease's own
/// link) closes only an `ai<n>` of that same lease (L3).
pub(crate) fn agent_close(workroom:&str,target:&str,anchor:Option<&str>)->Result<String,&'static str>{
 let (window,label,tab)=RUNTIME.with(|slot|{
  let Ok(slot)=slot.try_borrow() else{return Err(link_refusal::ENGINE_UNAVAILABLE)};let Some(runtime)=slot.as_ref() else{return Err(link_refusal::ENGINE_UNAVAILABLE)};
  let (key,view)=runtime.views.iter().find(|(_,v)|v.session==workroom&&v.shared.lock().unwrap().target.as_deref()==Some(target)).ok_or(link_refusal::VIEW_NOT_FOUND)?;
  if !agent_tab(key){return Err(link_refusal::NOT_AGENT_TAB);}
  {let s=view.shared.lock().unwrap();if s.closed||s.closing{return Err(link_refusal::VIEW_CLOSED);}if s.human||!tab_ownership::anchored_close_allowed(anchor,s.lease_anchor.as_deref()){return Err(link_refusal::NOT_HELD);}}
  let window=unsafe{atz_container_window(view.container)};if window.is_null(){return Err(link_refusal::VIEW_NOT_FOUND);}
  Ok((window as usize,view.window.clone(),tab_name(key).to_string()))
 })?;
 action_inner(window as *mut c_void,&label,workroom,"close",None,None,None,Some(&tab),Origin::AgentClose).map_err(|_|link_refusal::VIEW_CLOSED)?;
 Ok(tab)
}
/// Closed, with no login popup or popup window still waiting: what `open` releases.
fn view_done(v:&View)->bool{let s=v.shared.lock().unwrap();s.closed&&s.popups.is_empty()&&s.pending_windows.is_empty()}
/// Lets go of one AgentsToZ Browser profile before its data folder is deleted (2026-12-12 review). A closed view stays in
/// `runtime.views` (with the RequestContext that has the profile's folder open) until the next `open`; this drops the closed
/// views of that profile now. `released` is true only when nothing of that profile is left: an open or closing view, one with a
/// login popup, or a context still being prepared for it (another window opening that profile) keeps it, and the folder must
/// not be deleted (2026-12-12 second review: such a context is no longer dropped, which let the open recreate the folder).
/// CEF closes the profile's files when the last reference goes; that happens on this (the UI) thread, after this returns.
pub fn release_profile(profile_key:&str)->Value{
 if !safe_id(profile_key){return json!({"released":false,"reason":"invalid"});}
 RUNTIME.with(|slot|{
  let Ok(mut slot)=slot.try_borrow_mut() else{return json!({"released":false,"reason":"busy"});};
  let Some(runtime)=slot.as_mut() else{return release_answer(0,0);};
  recently_closed::discard_profile(runtime,profile_key);
  runtime.views.retain(|_,view|{
   if view.profile_key!=profile_key||!view_done(view){return true;}
   unsafe{atz_release_container(view.container);}
   false
  });
  let left=runtime.views.values().filter(|view|view.profile_key==profile_key).count();
  let preparing=runtime.pending.values().filter(|(_,_,key)|key==profile_key).count();
  release_answer(left,preparing)
 })
}
/// What `release_profile` answers once the profile's closed views are gone.
fn release_answer(views:usize,preparing:usize)->Value{
 if preparing>0{return json!({"released":false,"views":views,"reason":"preparing"});}
 json!({"released":views==0,"views":views})
}
/// The window that holds a Workroom's live pages (or a popup of them), so another window can say where they are.
pub fn session_window(id:&str)->Option<String>{RUNTIME.with(|slot|slot.borrow().as_ref().and_then(|runtime|runtime.views.values().find(|v|v.session==id&&!view_done(v)).map(|v|v.window.clone())))}
pub fn window_has_browsers(label:&str)->bool{RUNTIME.with(|slot|slot.borrow().as_ref().is_some_and(|runtime|runtime.recent.has_window(label)||runtime.views.values().any(|v|{let s=v.shared.lock().unwrap();v.window==label&&(!s.closed||!s.popups.is_empty()||!s.pending_windows.is_empty())})))}
pub fn before_exit() {
    devtools_bridge::stop();
    unsafe { atz_stop_pump(); }
    let Some(mut runtime) = RUNTIME.with(|slot| slot.borrow_mut().take()) else {
        return;
    };
    recently_closed::drain(&mut runtime);
    for view in runtime.views.values() {
        let (close_main, popups) = {
            let mut state = view.shared.lock().unwrap();
            state.closing = true;
            (!state.closed, state.popups.values().cloned().collect::<Vec<_>>())
        };
        for popup in popups {
            if popup.is_valid() != 0 {
                if let Some(host) = popup.host() {
                    host.close_browser(1);
                }
            }
        }
        // After OnBeforeClose, CEF permits IsValid but forbids GetHost.
        if close_main && view.browser.is_valid() != 0 {
            if let Some(host) = view.browser.host() {
                host.close_browser(1);
            }
        }
    }
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while runtime.views.values().any(|view| !view_done(view)) && std::time::Instant::now() < deadline {
        do_message_loop_work();
        unsafe { atz_drain_close_events(); }
    }
    let remaining = runtime.views.values().filter(|view| !view_done(view)).count();
    println!("ATZ_BROWSER_CLOSE_PENDING:{remaining}");
    for view in runtime.views.into_values() {
        unsafe { atz_release_container(view.container); }
        drop((view.browser, view.context, view.registration));
    }
    drop(runtime.pending);
    // Popup teardown can enqueue an AppKit close from OnBeforeClose. Service that
    // callback and the work it posts before giving up control of the native loop.
    unsafe { atz_drain_close_events(); }
    do_message_loop_work();
}
impl Engine{
 pub fn shutdown(self){
  #[cfg(feature="fixtures")]
  let started=std::time::Instant::now();
  #[cfg(feature="fixtures")]
  eprintln!("ATZ_WORKROOM_NATIVE_EXIT_PHASE cef-enter pid={} ms=0",std::process::id());
  cef::shutdown();
  #[cfg(feature="fixtures")]
  eprintln!("ATZ_WORKROOM_NATIVE_EXIT_PHASE cef-returned pid={} ms={}",std::process::id(),started.elapsed().as_millis());
  drop(self.loader);
  #[cfg(feature="fixtures")]
  eprintln!("ATZ_WORKROOM_NATIVE_EXIT_PHASE loader-released pid={} ms={}",std::process::id(),started.elapsed().as_millis());
 }
}
#[cfg(test)]mod download_name_tests{
 use super::{download_name,download_target};
 #[test]fn the_server_name_is_made_plain(){
  assert_eq!(download_name("report.csv").as_deref(),Some("report.csv"));
  assert_eq!(download_name("../../etc/passwd").as_deref(),Some("passwd"));
  assert_eq!(download_name("..\\..\\boot.ini").as_deref(),Some("boot.ini"));
  assert_eq!(download_name(".bashrc").as_deref(),Some("bashrc"));
  assert_eq!(download_name("a:b\u{0}\nc.txt").as_deref(),Some("a_b__c.txt"));
  assert_eq!(download_name("보고서 2026.pdf").as_deref(),Some("보고서 2026.pdf"));
  assert_eq!(download_name("..").as_deref(),None);
  assert_eq!(download_name("  ").as_deref(),None);
  assert_eq!(download_name(&"x".repeat(300)).map(|n|n.len()),Some(200));
  // Bytes, not characters: 100 Hangul characters are 300 bytes. The extension survives the cut.
  let korean=download_name(&format!("{}.pdf","가".repeat(100))).unwrap();
  assert!(korean.len()<=200&&korean.ends_with(".pdf")&&korean.starts_with('가'),"{korean}");
  let ascii=download_name(&format!("{}.pdf","a".repeat(300))).unwrap();
  assert_eq!((ascii.len(),ascii.ends_with(".pdf")),(200,true));
 }
 #[test]fn a_target_never_replaces_a_file_or_another_download(){
  let dir=std::env::temp_dir().join(format!("atz-dl-name-{}",std::process::id()));std::fs::create_dir_all(&dir).unwrap();
  let reserved=dir.join("agent-file.csv");
  assert_eq!(download_target(&reserved,"report.csv",&[]),dir.join("report.csv").to_string_lossy());
  assert_eq!(download_target(&reserved,"",&[]),reserved.to_string_lossy());
  assert_eq!(download_target(&reserved,"../x/.hidden",&[]),dir.join("hidden").to_string_lossy());
  std::fs::write(dir.join("report.csv"),"old").unwrap();
  assert_eq!(download_target(&reserved,"report.csv",&[]),dir.join("report (2).csv").to_string_lossy());
  let taken=vec![dir.join("report (2).csv").to_string_lossy().into_owned()];
  assert_eq!(download_target(&reserved,"report.csv",&taken),dir.join("report (3).csv").to_string_lossy());
  assert_eq!(download_target(&reserved,"README",&[]),dir.join("README").to_string_lossy());
  // A file at the reserved path was written by another download (the host never creates it): it is not replaced.
  std::fs::write(&reserved,"another download").unwrap();
  assert_eq!(download_target(&reserved,"",&[]),dir.join("agent-file (2).csv").to_string_lossy());
  std::fs::write(dir.join("export.csv"),"A").unwrap();
  let reserved_b=dir.join("export.csv");
  assert_eq!(download_target(&reserved_b,"export.csv",&[]),dir.join("export (2).csv").to_string_lossy());
  std::fs::remove_dir_all(&dir).unwrap();
 }
}
