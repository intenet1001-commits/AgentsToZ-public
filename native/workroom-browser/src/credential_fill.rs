//! Native-only credential input. This module is not a Tauri command and accepts no sidecar input directly.
use cef::*;
use serde_json::Value;
use std::{sync::{Arc,Mutex,mpsc::{self,Receiver,SyncSender}},time::Instant};
use zeroize::Zeroizing;
use super::{Shared,View,Runtime,devtools_bridge};

#[derive(Clone,Copy,Debug,PartialEq,Eq)]
pub enum Kind { Password, SiteUsername, MailCode,
    /// A Workroom sign-in (2026-12-01): one saved login fills the focused form's username and password fields together.
    SignIn,
    /// Whether the page still holds the sign-in: any password field with a value, or (r10, 2026-12-01) the filled password in
    /// any input or textarea of any type or in the page's text. `Filled` means none does. Its secret is the kept password (or empty).
    Clear }
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
pub enum Outcome { Filled, Refused, Unknown }
#[derive(Clone,Copy,PartialEq,Eq)]
enum Phase { Frame, World, Evaluate }
pub(super) struct Pending {
    id:i32, phase:Phase, origin:String, secret:Zeroizing<String>, extra:Zeroizing<String>, kind:Kind,
    generation:u64, deadline:Instant, completion:SyncSender<Outcome>, fixture:bool,
}

fn origin(input:&str,fixture:bool)->Option<String>{
    let url=url::Url::parse(input).ok()?;
    let permitted=url.scheme()=="https" || (fixture && url.scheme()=="http" && url.host_str()==Some("127.0.0.1"));
    if !permitted || url.host_str().is_none() || !url.username().is_empty() || url.password().is_some(){return None;}
    Some(url.origin().ascii_serialization())
}
fn safe_environment(browser:&Browser,shared:&Arc<Mutex<Shared>>,key:&str,p:&Pending)->bool{
    let (generation,container,closed,protected)={let s=shared.lock().unwrap();(s.document_generation,s.container,s.closed||s.closing,s.secret_protected)};
    if closed||!protected||generation!=p.generation||Instant::now()>=p.deadline||!devtools_bridge::protection_ready(key)||browser.is_loading()!=0{return false;}
    // The check types nothing, so it needs no focused, foreground field: only the same protected document of that origin.
    if p.kind==Kind::Clear{return browser.main_frame().is_some_and(|m|m.is_valid()!=0&&origin(&CefString::from(&m.url()).to_string(),p.fixture).as_deref()==Some(p.origin.as_str()));}
    if !p.fixture && !unsafe{super::atz_credential_environment(container as *mut _)}{return false;}
    let (Some(main),Some(focused))=(browser.main_frame(),browser.focused_frame()) else{return false};
    if main.is_valid()==0||focused.is_valid()==0||CefString::from(&main.identifier()).to_string()!=CefString::from(&focused.identifier()).to_string(){return false;}
    origin(&CefString::from(&main.url()).to_string(),p.fixture).as_deref()==Some(p.origin.as_str())
}
fn finish(pending:Pending,outcome:Outcome){let _=pending.completion.send(outcome);}
fn send(browser:&Browser,id:i32,method:&str,args:Option<&mut DictionaryValue>)->bool{
    browser.host().is_some_and(|h|h.execute_dev_tools_method(id,Some(&CefString::from(method)),args)!=0)
}

fn start(view:&View,key:&str,expected:&str,secret:String,kind:Kind,deadline:Instant,fixture:bool)->Result<Receiver<Outcome>, &'static str>{
    start_with(view,key,expected,secret,String::new(),kind,deadline,fixture)
}
#[allow(clippy::too_many_arguments)]
fn start_with(view:&View,key:&str,expected:&str,secret:String,extra:String,kind:Kind,deadline:Instant,fixture:bool)->Result<Receiver<Outcome>, &'static str>{
    let (secret,extra)=(Zeroizing::new(secret),Zeroizing::new(extra));
    let expected=origin(expected,fixture).filter(|o|o==expected).ok_or("invalid-origin")?;
    if kind==Kind::Clear{if secret.len()>4096||secret.chars().any(|c|c=='\0'){return Err("invalid-input");}}
    else if secret.is_empty()||secret.len()>4096||secret.chars().any(|c|c=='\0'){return Err("invalid-input");}
    if extra.len()>4096||extra.chars().any(|c|c=='\0')||kind!=Kind::SignIn&&!extra.is_empty()||Instant::now()>=deadline{return Err("invalid-input");}
    if kind==Kind::MailCode && (!(6..=8).contains(&secret.len()) || !secret.bytes().all(|b|b.is_ascii_digit())){return Err("invalid-input");}
    let (tx,rx)=mpsc::sync_channel(1);
    let (id,generation)={let mut s=view.shared.lock().map_err(|_|"unavailable")?;
        if s.credential.is_some(){return Err("busy");}
        let id=if s.next_credential_id==0{100}else{s.next_credential_id};
        if id>999_996{return Err("unavailable");}s.next_credential_id=id+3;(id,s.document_generation)};
    let pending=Pending{id,phase:Phase::Frame,origin:expected,secret,extra,kind,generation,deadline,completion:tx,fixture};
    if !safe_environment(&view.browser,&view.shared,key,&pending){return Err("refused");}
    view.shared.lock().map_err(|_|"unavailable")?.credential=Some(pending);
    if !send(&view.browser,id,"Page.getFrameTree",None){if let Some(p)=view.shared.lock().ok().and_then(|mut s|s.credential.take()){finish(p,Outcome::Refused);}return Err("unavailable");}
    Ok(rx)
}

/// One renderer task (isolated world, main frame): the page must still be the approved origin with focus, the person's focused
/// field must be the username or password field of a form that shows exactly one password field, and only then are the two
/// values set. The username field is the form's `autocomplete=username` field, else the last visible text/email/tel field
/// before the password field. A login with no username field gets the password alone. Nothing is read back from the page.
fn sign_in_expression(origin_json:&str,user_json:&str,secret_json:&str)->String{
    format!("(()=>{{if(location.origin!=={origin_json}||!document.hasFocus())return 'refused';const a=document.activeElement;if(!(a instanceof HTMLInputElement)||!a.isConnected)return 'refused';const shown=e=>e instanceof HTMLInputElement&&!e.disabled&&!e.readOnly&&e.isConnected&&e.getClientRects().length>0;const scope=a.form||document;const pw=[...scope.querySelectorAll('input[type=password]')].filter(shown);if(pw.length!==1)return 'refused';const p=pw[0];const before=e=>!!(e.compareDocumentPosition(p)&Node.DOCUMENT_POSITION_FOLLOWING);const users=[...scope.querySelectorAll('input')].filter(e=>shown(e)&&['text','email','tel'].includes(e.type)&&(e.form||null)===(p.form||null));const u=users.find(e=>e.autocomplete==='username')||users.filter(before).pop()||null;if(a!==p&&a!==u)return 'refused';const v=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;const set=(e,x)=>{{v.call(e,x);e.dispatchEvent(new Event('input',{{bubbles:true}}));e.dispatchEvent(new Event('change',{{bubbles:true}}));}};const user={user_json};if(u&&user)set(u,user);set(p,{secret_json});return 'filled';}})()")
}
/// Whether the main document (open shadow roots included) still holds the sign-in. Reads no value out; answers a fixed code.
/// r10 (2026-12-01): a field's type is not enough. A "show password" toggle turns the filled field into type=text, and a page
/// script can copy the value elsewhere; either would put the password in a screenshot once the AI has the page back. So the
/// kept password itself (`secret_json`, a JSON literal, in the isolated world like the fill) is looked for in every input and
/// textarea of any type and in the page's text. An empty literal (no kept password) leaves only the password-field check.
fn clear_expression(origin_json:&str,secret_json:&str)->String{
    format!("(()=>{{if(location.origin!=={origin_json})return 'refused';const s={secret_json};const has=e=>typeof e.value==='string'&&e.value!==''&&(e.type==='password'||(s!==''&&e.value.includes(s)));const held=r=>[...r.querySelectorAll('input,textarea')].some(has)||(s!==''&&((r.documentElement||r).textContent||'').includes(s))||[...r.querySelectorAll('*')].some(e=>e.shadowRoot&&held(e.shadowRoot));return held(document)?'refused':'filled';}})()")
}

/// Consume a reply for one native operation; all return values are fixed status codes, never field contents.
pub(super) fn reply(shared:&Arc<Mutex<Shared>>,key:&str,browser:Option<&mut Browser>,id:i32,success:i32,result:Option<&[u8]>)->bool{
    let matches=shared.lock().ok().and_then(|s|s.credential.as_ref().map(|p|p.id==id)).unwrap_or(false);
    if !matches{return false;}
    let Some(mut pending)=shared.lock().ok().and_then(|mut s|s.credential.take()) else{return true};
    let Some(browser)=browser else{let outcome=if pending.phase==Phase::Evaluate{Outcome::Unknown}else{Outcome::Refused};finish(pending,outcome);return true};
    if !safe_environment(browser,shared,key,&pending)||success!=1{
        let outcome=if pending.phase==Phase::Evaluate{Outcome::Unknown}else{Outcome::Refused};finish(pending,outcome);return true;
    }
    let value=result.and_then(|v|serde_json::from_slice::<Value>(v).ok());
    if pending.phase==Phase::Evaluate{
        let status=value.as_ref().and_then(|v|v.get("result")).and_then(|v|v.get("value")).and_then(Value::as_str);
        finish(pending,match status{Some("filled")=>Outcome::Filled,Some("refused")=>Outcome::Refused,_=>Outcome::Unknown});return true;
    }
    let Some(mut args)=dictionary_value_create() else{finish(pending,Outcome::Refused);return true};
    let method=if pending.phase==Phase::Frame{
        let tree=value.as_ref().and_then(|v|v.get("frameTree")).and_then(|v|v.get("frame"));
        let frame=tree.and_then(|v|v.get("id")).and_then(Value::as_str);
        let frame_origin=tree.and_then(|v|v.get("url")).and_then(Value::as_str).and_then(|u|origin(u,pending.fixture));
        let Some(frame)=frame.filter(|_|frame_origin.as_deref()==Some(pending.origin.as_str())) else{finish(pending,Outcome::Refused);return true};
        args.set_string(Some(&CefString::from("frameId")),Some(&CefString::from(frame)));
        args.set_string(Some(&CefString::from("worldName")),Some(&CefString::from("agentstoz-credential")));
        pending.phase=Phase::World;"Page.createIsolatedWorld"
    }else{
        let context=value.as_ref().and_then(|v|v.get("executionContextId")).and_then(Value::as_i64).and_then(|v|i32::try_from(v).ok());
        let Some(context)=context else{finish(pending,Outcome::Refused);return true};
        let origin_json=serde_json::to_string(&pending.origin).unwrap_or_default();
        let secret_json=Zeroizing::new(serde_json::to_string(pending.secret.as_str()).unwrap_or_default());
        let expression=match pending.kind{
            Kind::SignIn=>{
                let user_json=Zeroizing::new(serde_json::to_string(pending.extra.as_str()).unwrap_or_default());
                Zeroizing::new(sign_in_expression(&origin_json,user_json.as_str(),secret_json.as_str()))
            },
            Kind::Clear=>Zeroizing::new(clear_expression(&origin_json,secret_json.as_str())),
            _=>{
        let field=match pending.kind{Kind::Password=>"e.type==='password'",Kind::SiteUsername=>"['text','email'].includes(e.type)&&(e.autocomplete==='username'||e.form?.querySelector('input[type=password]'))",_=>"['text','tel','number','password'].includes(e.type)"};
        // The origin, focused element and native setter run in one renderer task. No key/beforeinput event can redirect it.
        let fixture_check=if pending.fixture {"if(e.value!=='AtzFixture123'||document.querySelector('#qa-visible')?.value!==''||document.activeElement===e)return 'refused';"}else{""};
        Zeroizing::new(format!("(()=>{{if(location.origin!=={origin_json}||!document.hasFocus())return 'refused';const e=document.activeElement;if(!(e instanceof HTMLInputElement)||!({field})||e.disabled||e.readOnly||!e.isConnected||!e.getClientRects().length)return 'refused';Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,{secret_literal});e.dispatchEvent(new Event('input',{{bubbles:true}}));e.dispatchEvent(new Event('change',{{bubbles:true}}));{fixture_check}return 'filled';}})()",secret_literal=secret_json.as_str()))
            }
        };
        args.set_int(Some(&CefString::from("contextId")),context);
        args.set_string(Some(&CefString::from("expression")),Some(&CefString::from(expression.as_str())));
        args.set_bool(Some(&CefString::from("returnByValue")),1);
        args.set_bool(Some(&CefString::from("silent")),1);
        pending.phase=Phase::Evaluate;"Runtime.evaluate"
    };
    pending.id+=1;let next=pending.id;
    if let Ok(mut s)=shared.lock(){s.credential=Some(pending);}else{return true;}
    if !send(browser,next,method,Some(&mut args)){if let Some(p)=shared.lock().ok().and_then(|mut s|s.credential.take()){finish(p,Outcome::Refused);}}
    true
}

/// Called only from the main thread after the app has consumed a native one-use grant.
/// Resolve the one visible tab owned by this Workroom, rather than trusting a caller's tab name.
pub fn visible_tab(label:&str,session:&str)->Result<String,&'static str>{
    super::RUNTIME.with(|slot|{let slot=slot.borrow();let runtime=slot.as_ref().ok_or("unavailable")?;
        let mut visible=runtime.views.iter().filter(|(_,v)|v.window==label&&v.session==session&&!super::view_done(v)&&unsafe{super::atz_container_visible(v.container)});
        let (key,_)=visible.next().ok_or("human-turn")?;
        if visible.next().is_some(){return Err("human-turn");}
        Ok(super::tab_name(key).to_owned())
    })
}
/// No field contents are read. The keychain uses the origin and profile of exactly this visible native tab.
pub fn site_identity(label:&str,session:&str,tab:&str)->Result<(String,String), &'static str>{
    let key=super::view_key(session,Some(tab)).map_err(|_|"invalid")?;
    super::RUNTIME.with(|slot|{
        let slot=slot.borrow();
        let view=slot.as_ref().and_then(|r|r.views.get(&key)).filter(|v|v.window==label).ok_or("unavailable")?;
        if super::view_done(view)||!unsafe{super::atz_container_visible(view.container)}||!view.shared.lock().map_err(|_|"unavailable")?.human {
            return Err("human-turn");
        }
        let frame=view.browser.main_frame().ok_or("wrong-origin")?;
        let url=CefString::from(&frame.url()).to_string();
        Ok((origin(&url,false).ok_or("wrong-origin")?,view.profile_key.clone()))
    })
}
pub fn protect(label:&str,session:&str,tab:Option<&str>)->Result<(),String>{
    let key=super::view_key(session,tab)?;super::RUNTIME.with(|slot|{let mut slot=slot.borrow_mut();let runtime=slot.as_mut().ok_or("Chromium unavailable")?;super::protect_profile(runtime,&key,label)})
}
pub fn ready(label:&str,session:&str,tab:Option<&str>)->bool{
    let Ok(key)=super::view_key(session,tab) else{return false};super::RUNTIME.with(|slot|slot.borrow().as_ref().is_some_and(|r|super::profile_protection_ready(r,&key,label)))
}
/// A native preflight only. The renderer repeats origin and focused-field checks atomically before touching a value.
pub fn current_origin(label:&str,session:&str,tab:Option<&str>)->Result<String,&'static str>{
    let key=super::view_key(session,tab).map_err(|_|"invalid")?;
    super::RUNTIME.with(|slot|{let slot=slot.borrow();let runtime=slot.as_ref().ok_or("unavailable")?;
        if !super::profile_protection_ready(runtime,&key,label){return Err("not-protected");}
        let view=runtime.views.get(&key).filter(|v|v.window==label).ok_or("unavailable")?;
        let s=view.shared.lock().map_err(|_|"unavailable")?;
        if s.closed||s.closing||!s.human||!s.secret_protected||view.browser.is_loading()!=0||!unsafe{super::atz_credential_environment(s.container as *mut _)}{return Err("human-turn");}
        drop(s);
        let (Some(main),Some(focused))=(view.browser.main_frame(),view.browser.focused_frame()) else{return Err("human-turn")};
        if main.is_valid()==0||focused.is_valid()==0||CefString::from(&main.identifier()).to_string()!=CefString::from(&focused.identifier()).to_string(){return Err("human-turn");}
        origin(&CefString::from(&main.url()).to_string(),false).ok_or("wrong-origin")
    })
}
/// Dispatch a one-use email link only inside the already protected, foreground Workroom view.
/// The caller passes it directly from native IMAP, and this function returns no URL or page data.
pub fn open_link(label:&str,session:&str,tab:Option<&str>,expected:&str,link:Zeroizing<String>,deadline:Instant)->Result<(), &'static str>{
    let actual=current_origin(label,session,tab)?;
    if actual!=expected{return Err("wrong-origin");}
    let key=super::view_key(session,tab).map_err(|_|"invalid")?;
    super::RUNTIME.with(|slot|{let slot=slot.borrow();let runtime=slot.as_ref().ok_or("unavailable")?;
        open_link_profile(runtime,&key,label,expected,link,deadline,false)
    })
}
pub(super) fn open_link_profile(runtime:&Runtime,key:&str,label:&str,expected:&str,link:Zeroizing<String>,deadline:Instant,fixture:bool)->Result<(), &'static str>{
    if Instant::now()>=deadline||link.len()>8192||!super::profile_protection_ready(runtime,key,label){return Err("refused");}
    if origin(expected,fixture).as_deref()!=Some(expected)||origin(&link,fixture).as_deref()!=Some(expected){return Err("wrong-origin");}
    let view=runtime.views.get(key).filter(|v|v.window==label).ok_or("unavailable")?;
    let state=view.shared.lock().map_err(|_|"unavailable")?;
    if state.closed||state.closing||!state.human||!state.secret_protected||view.browser.is_loading()!=0||!fixture&&!unsafe{super::atz_credential_environment(state.container as *mut _)}{return Err("human-turn");}
    drop(state);
    let (Some(mut main),Some(focused))=(view.browser.main_frame(),view.browser.focused_frame())else{return Err("human-turn")};
    if main.is_valid()==0||focused.is_valid()==0||CefString::from(&main.identifier()).to_string()!=CefString::from(&focused.identifier()).to_string()||origin(&CefString::from(&main.url()).to_string(),fixture).as_deref()!=Some(expected){return Err("human-turn");}
    if Instant::now()>=deadline{return Err("refused");}
    {let mut state=view.shared.lock().map_err(|_|"unavailable")?;state.link_origin=Some(expected.to_owned());state.notice=None;}
    main.load_url(Some(&CefString::from(link.as_str())));Ok(())
}
pub fn begin(label:&str,session:&str,tab:Option<&str>,origin:&str,secret:String,kind:Kind,deadline:Instant)->Result<Receiver<Outcome>, &'static str>{
    begin_inner(label,session,tab,origin,secret,kind,deadline,false)
}
fn begin_inner(label:&str,session:&str,tab:Option<&str>,origin:&str,secret:String,kind:Kind,deadline:Instant,fixture:bool)->Result<Receiver<Outcome>, &'static str>{
    let key=super::view_key(session,tab).map_err(|_|"invalid")?;
    super::RUNTIME.with(|slot|{let slot=slot.borrow();let runtime: &Runtime=slot.as_ref().ok_or("unavailable")?;start_profile(runtime,&key,label,origin,secret,kind,deadline,fixture)})
}
pub(super) fn start_profile(runtime:&Runtime,key:&str,label:&str,origin:&str,secret:String,kind:Kind,deadline:Instant,fixture:bool)->Result<Receiver<Outcome>, &'static str>{
    if !super::profile_protection_ready(runtime,key,label){return Err("not-protected");}
    let view=runtime.views.get(key).filter(|v|v.window==label).ok_or("unavailable")?;
    start(view,key,origin,secret,kind,deadline,fixture)
}

/// A Workroom sign-in fill (2026-12-01). Called only from the main thread after the person approved this one fill with
/// device-owner authentication and the native view is protected. `username` may be empty (password-only logins).
pub fn begin_sign_in(label:&str,session:&str,tab:Option<&str>,origin:&str,username:String,password:String,deadline:Instant)->Result<Receiver<Outcome>, &'static str>{
    let key=super::view_key(session,tab).map_err(|_|"invalid")?;
    super::RUNTIME.with(|slot|{let slot=slot.borrow();let runtime: &Runtime=slot.as_ref().ok_or("unavailable")?;sign_in_profile(runtime,&key,label,origin,username,password,deadline,false)})
}
#[allow(clippy::too_many_arguments)]
pub(super) fn sign_in_profile(runtime:&Runtime,key:&str,label:&str,origin:&str,username:String,password:String,deadline:Instant,fixture:bool)->Result<Receiver<Outcome>, &'static str>{
    if !super::profile_protection_ready(runtime,key,label){return Err("not-protected");}
    let view=runtime.views.get(key).filter(|v|v.window==label).ok_or("unavailable")?;
    if !view.shared.lock().map_err(|_|"unavailable")?.human{return Err("human-turn");}
    // r10: one kept password per profile, so the release check of that tab covers every page the profile lifts.
    if other_sign_in(runtime,key,&view.profile_key){return Err("busy");}
    // Kept natively until the release (unprotect_profile drops it) or the view closes: the clear check looks for this value.
    // Kept before the fill starts, so a fill whose outcome is unknown is still covered.
    view.shared.lock().map_err(|_|"unavailable")?.sign_in_secret=Some(Zeroizing::new(password.clone()));
    start_with(view,key,origin,password,username,Kind::SignIn,deadline,fixture)
}
fn other_sign_in(runtime:&Runtime,key:&str,profile:&str)->bool{
    runtime.views.iter().any(|(k,v)|k!=key&&v.profile_key==profile&&v.shared.lock().map(|s|s.sign_in_secret.is_some()).unwrap_or(true))
}
/// The tab of this Workroom that holds a sign-in's kept password (the one to check before a release), if any.
pub fn sign_in_tab(label:&str,session:&str)->Option<String>{
    super::RUNTIME.with(|slot|{let slot=slot.borrow();let runtime=slot.as_ref()?;
        runtime.views.iter().find(|(_,v)|v.window==label&&v.session==session&&v.shared.lock().map(|s|s.sign_in_secret.is_some()).unwrap_or(false)).map(|(k,_)|super::tab_name(k).to_owned())
    })
}
/// Before a protected profile goes back to the AI: ask the page (no value is read out) whether a password field still holds one.
pub fn begin_clear_check(label:&str,session:&str,tab:Option<&str>,deadline:Instant)->Result<Receiver<Outcome>, &'static str>{
    let key=super::view_key(session,tab).map_err(|_|"invalid")?;
    super::RUNTIME.with(|slot|{let slot=slot.borrow();let runtime: &Runtime=slot.as_ref().ok_or("unavailable")?;clear_profile(runtime,&key,label,deadline,false)})
}
pub(super) fn clear_profile(runtime:&Runtime,key:&str,label:&str,deadline:Instant,fixture:bool)->Result<Receiver<Outcome>, &'static str>{
    if !super::profile_protection_ready(runtime,key,label){return Err("not-protected");}
    let view=runtime.views.get(key).filter(|v|v.window==label).ok_or("unavailable")?;
    let secret={let s=view.shared.lock().map_err(|_|"unavailable")?;if !s.human||s.closed||s.closing||s.credential.is_some(){return Err("human-turn");}
        Zeroizing::new(s.sign_in_secret.as_ref().map(|v|v.as_str().to_owned()).unwrap_or_default())};
    // Another tab of the profile keeps a password this check would not look at: the protection stays.
    if other_sign_in(runtime,key,&view.profile_key){return Err("held");}
    if view.browser.is_loading()!=0{return Err("loading");}
    let main=view.browser.main_frame().ok_or("unavailable")?;
    let current=origin(&CefString::from(&main.url()).to_string(),fixture).ok_or("wrong-origin")?;
    start_with(view,key,&current,secret.as_str().to_owned(),String::new(),Kind::Clear,deadline,fixture)
}
/// Lift a sign-in's protection only after `begin_clear_check` answered `Filled` (no password field holds a value). The person
/// still holds the page; handing it to the AI stays a separate lock the app makes.
pub fn release_protection(label:&str,session:&str,tab:Option<&str>)->Result<(), &'static str>{
    let key=super::view_key(session,tab).map_err(|_|"invalid")?;
    super::RUNTIME.with(|slot|{let slot=slot.borrow();let runtime=slot.as_ref().ok_or("unavailable")?;super::unprotect_profile(runtime,&key,label)})
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn credential_origin_refuses_deceptive_and_unencrypted_urls(){
        assert_eq!(origin("https://auth.openai.com/login",false).as_deref(),Some("https://auth.openai.com"));
        for bad in ["http://auth.openai.com", "https://user@auth.openai.com", "https://auth.openai.com@evil.test", "file:///tmp/password", "http://127.0.0.1:1234"]{
            assert_eq!(origin(bad,false),None);
        }
        assert_eq!(origin("http://127.0.0.1:1234",true).as_deref(),Some("http://127.0.0.1:1234"));
        assert_eq!(origin("http://localhost:1234",true),None);
    }
    #[test]
    fn sign_in_and_clear_scripts_carry_values_only_as_json_literals(){
        let user=serde_json::to_string("a'b\"c</script>").unwrap();let pass=serde_json::to_string("p\\w\u{2028}").unwrap();
        let script=sign_in_expression("\"https://example.test\"",&user,&pass);
        assert!(script.contains(&user)&&script.contains(&pass));
        assert!(script.contains("pw.length!==1")&&script.contains("a!==p&&a!==u")&&script.contains("document.hasFocus()"));
        let clear=clear_expression("\"https://example.test\"",&pass);
        assert!(clear.contains("shadowRoot")&&clear.contains("'refused':'filled'")&&clear.contains(&pass));
        // r10: the check is about the filled value in any field type and in the page's text, not only type=password fields.
        assert!(clear.contains("querySelectorAll('input,textarea')")&&clear.contains("e.value.includes(s)")&&clear.contains("textContent")&&!clear.contains("input[type=password]"));
        assert!(clear_expression("\"https://example.test\"","\"\"").contains("const s=\"\";"));
    }
}
