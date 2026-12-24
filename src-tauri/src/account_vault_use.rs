//! Native-only secret use. Tauri receives grant metadata and returns only fixed outcome codes.
use crate::account_vault_grant::{Binding,GrantRegistry,Use,Refusal};
use std::sync::Arc;

fn refusal(reason:Refusal)->&'static str{match reason{
    Refusal::Invalid=>"grant-invalid",Refusal::Expired=>"grant-expired",Refusal::Used=>"grant-used",
    Refusal::WrongOrigin=>"wrong-origin",Refusal::WrongField=>"not-secure-field",Refusal::Capacity|Refusal::Unavailable=>"unavailable",
}}
fn local_main(window:&tauri::WebviewWindow)->bool{
    let Ok(url)=window.url() else{return false};
    window.label()=="main" && crate::browser_keychain::bundled_app_page(&url) && window.is_focused().unwrap_or(false)
}

#[cfg(all(target_os="macos",feature="embedded-browser"))]
pub(crate) async fn main_call<T:Send+'static>(app:&tauri::AppHandle,work:impl FnOnce()->T+Send+'static)->Result<T,&'static str>{
    let (tx,rx)=std::sync::mpsc::sync_channel(1);
    app.run_on_main_thread(move||{let _=tx.send(work());}).map_err(|_|"unavailable")?;
    tauri::async_runtime::spawn_blocking(move||rx.recv_timeout(std::time::Duration::from_secs(5)).map_err(|_|"unavailable"))
        .await.map_err(|_|"unavailable")?
}

/// This command receives no password, code, mail body, or login link, and never returns any of them.
#[tauri::command]
pub(crate) async fn account_vault_fill(app:tauri::AppHandle,window:tauri::WebviewWindow,registry:tauri::State<'_,Arc<GrantRegistry>>,
    grant_id:String,session_id:String,target_id:String,agent:String,account_id:String,mail_address:Option<String>,operation:String,tab:Option<String>)->Result<serde_json::Value,&'static str>{
    if !local_main(&window){return Err("unavailable");}
    let kind=match operation.as_str(){"credential-fill"=>Use::Password,"mail-code"=>Use::MailCode,_=>return Err("invalid")};
    let binding=Binding{session:session_id,target:target_id,agent,account:account_id,mail_address};
    let registry=registry.inner().clone();registry.check(&grant_id,&binding,kind).map_err(refusal)?;
    #[cfg(all(target_os="macos",feature="embedded-browser"))]
    {
        use agentstoz_workroom_browser::credential_fill::{self,Kind,Outcome};
        let session=binding.session.clone();
        let visible_tab=main_call(&app,move||credential_fill::visible_tab("main",&session)).await??;
        if tab.as_deref().is_some_and(|requested|requested!=visible_tab){return Err("human-turn");}
        let tab=Some(visible_tab);
        let session=binding.session.clone();let tab_name=tab.clone();
        main_call(&app,move||credential_fill::protect("main",&session,tab_name.as_deref()).map_err(|e|crate::browser_protect_error::protect_error_code(&e))).await??;
        let mut ready=false;
        for _ in 0..80 {
            let session=binding.session.clone();let tab_name=tab.clone();
            if main_call(&app,move||credential_fill::ready("main",&session,tab_name.as_deref())).await?{ready=true;break;}
            tauri::async_runtime::spawn_blocking(||std::thread::sleep(std::time::Duration::from_millis(50))).await.map_err(|_|"unavailable")?;
        }
        if !ready{return Err("human-turn");}
        // The request can arrive while the person is still moving focus from the chat.
        // Wait for an idle, focused browser without reading a secret or consuming the grant.
        let deadline=std::time::Instant::now()+std::time::Duration::from_secs(20);
        let actual=loop{
            registry.check(&grant_id,&binding,kind).map_err(refusal)?;
            let session=binding.session.clone();let tab_name=tab.clone();
            match main_call(&app,move||credential_fill::current_origin("main",&session,tab_name.as_deref())).await?{
                Ok(v)=>break v,
                Err("wrong-origin")=>{registry.revoke(&grant_id);return Err("wrong-origin")},
                Err("human-turn") if std::time::Instant::now()<deadline=>{
                    tauri::async_runtime::spawn_blocking(||std::thread::sleep(std::time::Duration::from_millis(250))).await.map_err(|_|"unavailable")?;
                },
                Err(e)=>return Err(e),
            }
        };
        let permit=registry.consume(&grant_id,&binding,kind,&actual,true).map_err(refusal)?;
        let slot=match kind{Use::Password=>format!("agent:{}:{}",binding.agent,binding.account),Use::MailCode=>format!("mail:{}",permit.mail_address.as_deref().ok_or("grant-invalid")?)};
        let expected=if kind==Use::Password{actual.clone()}else{String::new()};
        let password=tauri::async_runtime::spawn_blocking(move||crate::browser_keychain::read_for_use(&slot,&expected)).await.map_err(|_|"unavailable")??;
        let secret=match kind{
            Use::Password=>password,
            Use::MailCode=>{
                let mail=permit.mail_address.clone().ok_or("grant-invalid")?;let agent=binding.agent.clone();let origin=actual.clone();let expiry=permit.expires;
                let value=tauri::async_runtime::spawn_blocking(move||crate::account_vault_mail::read_until(&mail,password.as_str(),&agent,permit.approved_at,&origin,expiry)).await.map_err(|_|"unavailable")?.map_err(|_|"mail-unavailable")?;
                match value{
                    Some(crate::account_vault_mail::MailValue::Code(code))=>code,
                    Some(crate::account_vault_mail::MailValue::Link(link))=>{
                        let session=binding.session.clone();let tab_name=tab.clone();let expected=actual.clone();
                        // A late main-thread dispatch must never start a navigation after its caller times out.
                        let deadline=permit.expires.min(std::time::Instant::now()+std::time::Duration::from_secs(4));
                        return match main_call(&app,move||credential_fill::open_link("main",&session,tab_name.as_deref(),&expected,link,deadline)).await{
                            Ok(Ok(()))=>Ok(serde_json::json!({"outcome":"link-opened"})),
                            Ok(Err(_))=>{registry.revoke(&grant_id);Err("human-turn")},
                            Err(_)=>{registry.revoke(&grant_id);Err("unknown")},
                        };
                    },
                    None=>return Err("not-found"),
                }
            }
        };
        let session=binding.session.clone();let tab_name=tab.clone();let expiry=permit.expires;let text=zeroize::Zeroizing::new(secret.as_str().to_owned());
        let native_kind=if kind==Use::Password{Kind::Password}else{Kind::MailCode};
        let receiver=match main_call(&app,move||credential_fill::begin("main",&session,tab_name.as_deref(),&actual,text.as_str().to_owned(),native_kind,expiry)).await{
            Ok(Ok(receiver))=>receiver,Ok(Err(_))=>{registry.revoke(&grant_id);return Err("human-turn")},
            Err(_)=>{registry.revoke(&grant_id);return Err("unknown")},
        };
        let outcome=tauri::async_runtime::spawn_blocking(move||receiver.recv_timeout(std::time::Duration::from_secs(10))).await.map_err(|_|"unavailable")?;
        match outcome{
            Ok(Outcome::Filled)=>Ok(serde_json::json!({"outcome":"filled"})),
            Ok(Outcome::Refused)=>{registry.revoke(&grant_id);Err("human-turn")},
            Ok(Outcome::Unknown)|Err(_)=>{registry.revoke(&grant_id);Err("unknown")},
        }
    }
    #[cfg(not(all(target_os="macos",feature="embedded-browser")))]
    {let _=(app,binding,registry,tab);Err("unsupported-control")}
}
