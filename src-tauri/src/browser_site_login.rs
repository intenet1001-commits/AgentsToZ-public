use crate::workroom_browser::personal_space_profile;

/// A human action. Origin, profile and field focus are checked in the native browser; no credential is returned.
#[tauri::command]
pub async fn fill_personal_browser_login(app:tauri::AppHandle,window:tauri::WebviewWindow,session_id:String,field:String)->Result<&'static str,&'static str>{
 let page=window.url().map_err(|_|"unavailable")?;
 let personal=session_id=="agentstoz-browser-hub"||personal_space_profile(&session_id).is_some();
 if !personal||!crate::workroom_browser::browser_profile_scope(window.label(),&session_id,None)||!crate::browser_keychain::bundled_app_page(&page)
  || !window.is_focused().unwrap_or(false){return Err("unavailable");}
 let username=match field.as_str(){"username"=>true,"password"=>false,_=>return Err("invalid")};
 #[cfg(all(target_os="macos",feature="embedded-browser"))]
 {
  use agentstoz_workroom_browser::credential_fill::{self,Kind,Outcome};
  use crate::account_vault_use::main_call;
  use std::time::{Duration,Instant,SystemTime,UNIX_EPOCH};
  let label=window.label().to_owned();
  let identity={
   let (label,session)=(label.clone(),session_id.clone());
   main_call(&app,move||{
    let tab=credential_fill::visible_tab(&label,&session)?;
    let (origin,profile)=credential_fill::site_identity(&label,&session,&tab)?;
    Ok::<_,&'static str>((tab,origin,profile))
   }).await??
  };
  let (tab,origin,profile)=identity;
  let auth_origin=origin.clone();
  let wall_deadline=(SystemTime::now()+Duration::from_secs(60)).duration_since(UNIX_EPOCH).map_err(|_|"unavailable")?.as_millis() as u64;
  let secret_origin=origin.clone();
  let secret_profile=profile.clone();
  let secret=tauri::async_runtime::spawn_blocking(move||{
   crate::browser_keychain::approve_site_field(&auth_origin,wall_deadline)?;
   crate::browser_keychain::read_site_field(&secret_origin,&secret_profile,username)
  }).await.map_err(|_|"unavailable")??;
  let deadline=Instant::now()+Duration::from_secs(15);
  let (protected_label,protected_session,protected_tab)=(label.clone(),session_id.clone(),tab.clone());
  let protected_identity=(origin.clone(),profile.clone());
  main_call(&app,move||{
   if Instant::now()>=deadline{return Err("expired");}
   if credential_fill::site_identity(&protected_label,&protected_session,&protected_tab)?!=protected_identity{return Err("wrong-origin");}
   credential_fill::protect(&protected_label,&protected_session,Some(&protected_tab)).map_err(|e|crate::browser_protect_error::protect_error_code(&e))
  }).await??;
  loop{
   if Instant::now()>=deadline{return Err("human-turn");}
   let (label,session,tab)=(label.clone(),session_id.clone(),tab.clone());
   let expected=(origin.clone(),profile.clone());
   let ready=main_call(&app,move||match credential_fill::site_identity(&label,&session,&tab){
    Ok(value) if value==expected => Ok(credential_fill::current_origin(&label,&session,Some(&tab)).is_ok()),
    _=>Err("wrong-origin")
   }).await??;
   if ready{break;}
   tauri::async_runtime::spawn_blocking(||std::thread::sleep(Duration::from_millis(200))).await.map_err(|_|"unavailable")?;
  }
  let receiver=main_call(&app,move||{
   if credential_fill::site_identity(&label,&session_id,&tab)?!=(origin.clone(),profile){return Err("wrong-origin");}
   credential_fill::begin(&label,&session_id,Some(&tab),&origin,secret.as_str().to_owned(),
    if username{Kind::SiteUsername}else{Kind::Password},deadline)
  }).await??;
  match tauri::async_runtime::spawn_blocking(move||receiver.recv_timeout(Duration::from_secs(10))).await.map_err(|_|"unavailable")?{
   Ok(Outcome::Filled)=>Ok("filled"),Ok(Outcome::Refused)=>Err("human-turn"),_=>Err("unknown")
  }
 }
 #[cfg(not(all(target_os="macos",feature="embedded-browser")))]
 {let _=(app,username);Err("unavailable")}
}
