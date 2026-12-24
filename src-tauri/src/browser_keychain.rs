use tauri::Url;

#[cfg(target_os="macos")]
static MAIL_OPERATION_BUSY:std::sync::atomic::AtomicBool=std::sync::atomic::AtomicBool::new(false);
#[cfg(target_os="macos")]
struct MailOperationGuard(bool);
#[cfg(target_os="macos")]
impl MailOperationGuard{
    fn acquire(is_mail:bool)->Result<Self,&'static str>{
        if is_mail&&MAIL_OPERATION_BUSY.swap(true,std::sync::atomic::Ordering::AcqRel){return Err("busy");}Ok(Self(is_mail))
    }
}
#[cfg(target_os="macos")]
impl Drop for MailOperationGuard{fn drop(&mut self){if self.0{MAIL_OPERATION_BUSY.store(false,std::sync::atomic::Ordering::Release);}}}

/// The bundled app page. The main window reports `tauri://localhost`, whose path is empty (see
/// browser_open_request); the browser window reports `/index.html?…`. Refusing the empty path refused every
/// mail and login save made from the main window, such as App Settings and the help desk.
pub(crate) fn bundled_app_page(page: &Url) -> bool {
    page.scheme() == "tauri" && page.host_str() == Some("localhost") && matches!(page.path(), "" | "/" | "/index.html")
}

fn trusted_browser(label: &str, page: &Url) -> bool {
    matches!(label, "main" | crate::browser_window::LABEL) && bundled_app_page(page)
}

/// The bridge's answer: a result in the low nibble, and for a save which import files it wrote (16 Apple, 32 Google,
/// 64 an import file could not be written). The keychain save itself succeeded whenever the result is 1.
fn bridge_result(code: i32) -> Result<&'static str, &'static str> {
    match (code & 0x0f, code & 0x70) {
        (1, flags) if flags & 64 != 0 => Ok("saved-export-failed"),
        (1, 0) => Ok("saved"),
        (1, 16) => Ok("saved-apple"),
        (1, 32) => Ok("saved-google"),
        (1, 48) => Ok("saved-apple-google"),
        (2, 0) => Ok("viewed"),
        (3, 0) => Ok("removed"),
        (4, 0) => Ok("cancelled"),
        (5, 0) => Ok("missing"),
        (6, 0) => Err("invalid"),
        (8, 0) => Ok("purged"),
        (9, 0) => Ok("expired"),
        (10, 0) => Ok("focus-lost"),
        _ => Err("unavailable"),
    }
}

/// Removes import files an earlier run left behind (the app quit before their ten-minute removal).
pub(crate) fn purge_stale_imports() {
    #[cfg(target_os = "macos")]
    unsafe { mac::AgentsToZBrowserKeychainPurge() }
}

/// Which vault entry: `None` is the site login keyed by its origin. `agent:<codex|claude|agy>:<account id>` is an AI account's
/// sign-in (several accounts share one sign-in site) and `mail:<address>` an email account whose app password reads
/// verification mail. Anything else is refused — the slot names a keychain account, so it stays a closed shape.
pub(crate) fn keychain_slot(slot: Option<&str>) -> Option<String> {
    let Some(slot) = slot.filter(|s| !s.is_empty()) else { return Some(String::new()) };
    if slot.len() > 300 || slot.chars().any(|c| c.is_control() || c.is_whitespace()) { return None; }
    if let Some(rest) = slot.strip_prefix("agent:") {
        let (agent, account) = rest.split_once(':')?;
        let id_ok = account == "host-default" || account.strip_prefix("acct_").is_some_and(|id| {
            let bytes = id.as_bytes();
            bytes.len() == 36 && bytes.iter().enumerate().all(|(i, byte)| match i {
                8 | 13 | 18 | 23 => *byte == b'-',
                14 => (b'1'..=b'8').contains(byte),
                19 => matches!(*byte, b'8' | b'9' | b'a' | b'b'),
                _ => byte.is_ascii_digit() || (b'a'..=b'f').contains(byte),
            })
        });
        return (matches!(agent, "codex" | "claude" | "agy") && id_ok).then(|| slot.to_string());
    }
    let address = slot.strip_prefix("mail:")?;
    let (user, domain) = address.split_once('@')?;
    let ok = !user.is_empty() && user.len() <= 64 && domain.contains('.') && !domain.starts_with('.') && !domain.ends_with('.')
        && address.len() <= 254 && address == address.to_ascii_lowercase()
        && address.chars().all(|c| c.is_ascii_alphanumeric() || "@._+-".contains(c)) && address.matches('@').count() == 1;
    ok.then(|| slot.to_string())
}

fn keychain_origin(address: &str) -> Option<String> {
    if address.len() > 2048 || address.trim() != address || address.chars().any(char::is_control) {
        return None;
    }
    let url = Url::parse(address).ok()?;
    if url.scheme() != "https" || url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    Some(url.origin().ascii_serialization())
}

fn operation_allowed(operation:&str,slot:&str,verify_mail:bool)->bool{
    if operation=="scope" {return slot.is_empty() && !verify_mail;}
    // Each AgentsToZ Browser profile has its keychain (2026-12-12): the site logins' profile lists, read and unlinked.
    if matches!(operation,"list"|"unlink") {return slot.is_empty() && !verify_mail;}
    if !matches!(operation,"save"|"view"|"browse"|"remove"|"purge"|"verify"){return false;}
    // 「browse」 names no entry: after authenticating, the person picks one of the saved sites in the native window.
    if operation=="browse"&&(!slot.is_empty()||verify_mail){return false;}
    if verify_mail&&(operation!="save"||!slot.starts_with("mail:")){return false;}
    operation!="verify"||(slot.starts_with("mail:")&&!verify_mail)
}

/// The site an operation names. 「browse」 names none; every other operation must name an https site.
/// Before 「browse」, 「저장한 로그인 보기」 needed the exact address typed first and showed nothing of what was saved:
/// with an empty address the button was simply off (2026-11-24).
fn operation_origin(operation:&str,address:&str)->Option<String>{
    if operation=="browse"{return address.is_empty().then(String::new);}
    if matches!(operation,"list"|"unlink"){return address.is_empty().then(String::new);}
    keychain_origin(address)
}

/// One line in the system log for a refusal made here, before anything native ran: the reason word, nothing else.
fn note(reason:&'static str){
    #[cfg(target_os="macos")]
    if let Ok(text)=std::ffi::CString::new(reason){unsafe{mac::AgentsToZBrowserKeychainNote(text.as_ptr())}}
    #[cfg(not(target_os="macos"))]
    let _=reason;
}

/// Only native, already-authorized operations may call this. It is deliberately not a Tauri command.
pub(crate) fn read_for_use(slot:&str, expected_origin:&str) -> Result<zeroize::Zeroizing<String>, &'static str> {
    let slot=keychain_slot(Some(slot)).filter(|s|!s.is_empty()).ok_or("invalid")?;
    if slot.starts_with("agent:") {
        if keychain_origin(expected_origin).as_deref()!=Some(expected_origin) {return Err("invalid");}
    } else if !slot.starts_with("mail:") || !expected_origin.is_empty() {return Err("invalid");}
    #[cfg(target_os = "macos")]
    return mac::read_for_use(&slot,expected_origin);
    #[cfg(not(target_os = "macos"))]
    {let _=(slot,expected_origin);Err("unavailable")}
}

/// Native confirmation and device-owner authentication. It returns no grant on cancellation or expiry.
pub(crate) fn approve_for_use(agent:&str,label:&str,origin:&str,mail:Option<&str>,deadline:u64)->Result<(), &'static str>{
    #[cfg(target_os = "macos")]
    return mac::approve_for_use(agent,label,origin,mail.unwrap_or(""),deadline);
    #[cfg(not(target_os = "macos"))]
    {let _=(agent,label,origin,mail,deadline);Err("unavailable")}
}

/// The profile key 「unlink」 may name: a profile the person can delete. Never the original default profile — its data is never
/// removed (the panel and the sidecar also refuse whichever profile the list file names as the default).
fn unlinkable_profile(key:&str)->bool{
    key!="agentstoz-browser-hub" && crate::workroom_browser::valid_personal_profile(key)
}

/// The answer to 「list」 and 「unlink」 as the screen receives it: JSON text, rebuilt here from the bridge's payload so that only
/// the expected fields (addresses, profile keys, counts) ever reach the page. 「unlink」 reports the three states the screen
/// shows: `confirmed` (every login naming the profile was rewritten), `failed` (nothing was written: cancelled before), and
/// `unknown` (writes ran and at least one login could not be read or rewritten — the person checks the list).
fn profiles_answer(operation:&str,code:i32,payload:&[u8])->Result<String,&'static str>{
    use serde_json::{json,Value};
    let failed=|reason:&str|Ok(json!({"state":"failed","reason":reason}).to_string());
    match code{
        4=>return failed("cancelled"),9=>return failed("expired"),10=>return failed("focus-lost"),
        6=>return Err("invalid"),
        1|2=>{}
        _=>return Err("unavailable"),
    }
    let value:Value=serde_json::from_slice(payload).map_err(|_|"unavailable")?;
    if operation=="list"&&code==2{
        let logins=value.get("logins").and_then(Value::as_array).ok_or("unavailable")?;
        let mut rows=Vec::new();
        for login in logins.iter().take(200){
            let Some(origin)=login.get("origin").and_then(Value::as_str).filter(|origin|keychain_origin(origin).as_deref()==Some(*origin)) else{continue};
            if login.get("unreadable").and_then(Value::as_bool)==Some(true){rows.push(json!({"origin":origin,"unreadable":true}));continue;}
            let profiles=match login.get("profiles"){
                Some(Value::Array(keys))=>Value::Array(keys.iter().filter_map(Value::as_str)
                    .filter(|key|*key=="*"||crate::workroom_browser::valid_personal_profile(key)).take(64).map(|key|Value::from(key.to_owned())).collect()),
                _=>Value::Null,
            };
            rows.push(json!({"origin":origin,"profiles":profiles}));
        }
        let more=value.get("more").and_then(Value::as_bool).unwrap_or(false)||logins.len()>200;
        return Ok(json!({"state":"listed","logins":rows,"more":more}).to_string());
    }
    if operation=="unlink"&&code==1{
        let count=|key:&str|value.get(key).and_then(Value::as_u64).ok_or("unavailable");
        let (updated,emptied,failed)=(count("updated")?,count("emptied")?,count("failed")?);
        let state=if failed==0{"confirmed"}else{"unknown"};
        return Ok(json!({"state":state,"updated":updated,"emptied":emptied,"failed":failed}).to_string());
    }
    Err("unavailable")
}

#[tauri::command]
pub(crate) async fn browser_keychain(window: tauri::WebviewWindow, operation: String, address: String, slot: Option<String>, expires_at_ms: Option<u64>, verify_mail: Option<bool>, profile_scope: Option<Vec<String>>, profile_key: Option<String>) -> Result<std::borrow::Cow<'static, str>, &'static str> {
    let page = window.url().map_err(|_| "unavailable")?;
    let trusted = trusted_browser(window.label(), &page);
    // The click that brings AgentsToZ forward can arrive just before macOS reports the window as focused.
    // Wait briefly instead of refusing that click; a window that stays in the background is still refused.
    let focused = trusted && (window.is_focused().unwrap_or(false) || {
        let probe = window.clone();
        tauri::async_runtime::spawn_blocking(move || wait_for_focus(|| probe.is_focused().unwrap_or(false), FOCUS_GRACE)).await.unwrap_or(false)
    });
    if let Err(reason)=window_gate(trusted, focused){note(reason);return Err(reason);}
    let slot = keychain_slot(slot.as_deref()).ok_or("invalid")?;
    let verify_mail=verify_mail.unwrap_or(false);
    if !operation_allowed(&operation,&slot,verify_mail){return Err("invalid");}
    let origin = operation_origin(&operation,&address).ok_or("invalid")?;
    let scope = match (operation.as_str(), profile_scope) {
        ("scope",Some(keys)) if valid_site_scope(&keys) => serde_json::to_string(&keys).map_err(|_| "invalid")?,
        // A site login saved from a profile names that profile (or 「*」 by the person's choice) — 2026-12-12.
        ("save",Some(keys)) if slot.is_empty() && !verify_mail && valid_site_scope(&keys) => serde_json::to_string(&keys).map_err(|_| "invalid")?,
        ("scope",_)|(_,Some(_)) => return Err("invalid"),
        _ => String::new(),
    };
    let profile_key = match (operation.as_str(), profile_key) {
        ("unlink",Some(key)) if unlinkable_profile(&key) => key,
        ("unlink",_)|(_,Some(_)) => return Err("invalid"),
        _ => String::new(),
    };
    if matches!(operation.as_str(),"list"|"unlink") {
        if expires_at_ms.is_some() {return Err("invalid");}
        #[cfg(target_os = "macos")]
        return tauri::async_runtime::spawn_blocking(move || {
            let (code,payload)=mac::profiles(&operation,&profile_key,0)?;
            profiles_answer(&operation,code,&payload).map(std::borrow::Cow::Owned)
        }).await.map_err(|_| "unavailable")?;
        #[cfg(not(target_os = "macos"))]
        {let _=profile_key;return Err("unavailable");}
    }
    let deadline = match expires_at_ms {
        None => 0,
        Some(deadline) if operation == "save" => {
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|_| "unavailable")?.as_millis();
            if deadline as u128 <= now { return Ok("expired".into()); }
            if deadline as u128 > now + 600_000 { return Err("invalid"); }
            deadline
        }
        _ => return Err("invalid"),
    };
    #[cfg(target_os = "macos")]
    return tauri::async_runtime::spawn_blocking(move || {
        let _guard=MailOperationGuard::acquire(slot.starts_with("mail:"))?;
        let result=mac::perform(&origin,&slot,&operation,&scope,deadline)?;
        let checking=if operation=="verify"{if result!="viewed"{return Ok(result.into());}true}else{result=="saved"&&verify_mail};
        if !checking{return Ok(result.into());}
        // Saving has already succeeded. Never repeat it when the optional connection check is uncertain.
        let focused=wait_for_focus(||window.url().ok().is_some_and(|page|trusted_browser(window.label(),&page))&&window.is_focused().unwrap_or(false),std::time::Duration::from_secs(3));
        let checked=check_saved_mail(&slot,focused,||read_for_use(&slot,""),|mail,password|{
            let deadline=std::time::Instant::now()+std::time::Duration::from_secs(25);
            let mut session=crate::account_vault_mail::connect(mail,password,deadline).map_err(|_|())?;
            session.select("INBOX").map_err(|_|())?;
            // Drop the session after SELECT. No message is read or marked, and no extra command is sent on error.
            Ok(())
        });
        Ok(if operation=="verify"{match checked{"saved-mail-connected"=>"mail-connected","saved-mail-check-skipped"=>"mail-check-skipped",_=>"mail-unavailable"}}else{checked}.into())
    }).await.map_err(|_| "unavailable")?;
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (origin, slot, deadline, verify_mail, scope);
        Err("unavailable")
    }
}

fn valid_site_scope(keys:&[String])->bool {
    keys.len()==1&&keys[0]=="*" || (1..=64).contains(&keys.len())
      && keys.iter().all(|key| crate::workroom_browser::valid_personal_profile(key))
}

#[cfg(all(target_os="macos",feature="embedded-browser"))]
pub(crate) fn approve_site_field(origin:&str, deadline:u64)->Result<(),&'static str>{
    if keychain_origin(origin).as_deref()!=Some(origin){return Err("invalid");}
    match mac::perform(origin,"","site-use","",deadline)?{
        "viewed"=>Ok(()),"cancelled"=>Err("cancelled"),_=>Err("unavailable")
    }
}

#[cfg(all(target_os="macos",feature="embedded-browser"))]
pub(crate) fn read_site_field(origin:&str,profile:&str,username:bool)->Result<zeroize::Zeroizing<String>,&'static str>{
    if keychain_origin(origin).as_deref()!=Some(origin)|| !crate::workroom_browser::valid_personal_profile(profile){return Err("invalid");}
    mac::read_site_field(origin,profile,username)
}

/// A Workroom sign-in (2026-12-01) reads only a login saved for every profile (`*`). The scope string is not a profile key,
/// so an entry limited to the person's own browser profiles never matches it.
pub(crate) const WORKROOM_SITE_SCOPE:&str="@workroom";
#[cfg(all(target_os="macos",feature="embedded-browser"))]
pub(crate) fn read_workroom_site_field(origin:&str,username:bool)->Result<zeroize::Zeroizing<String>,&'static str>{
    if keychain_origin(origin).as_deref()!=Some(origin){return Err("invalid");}
    mac::read_site_field(origin,WORKROOM_SITE_SCOPE,username)
}

const FOCUS_GRACE:std::time::Duration=std::time::Duration::from_millis(1500);

/// Nothing has been asked or stored when this refuses, so each reason can be named to the person.
fn window_gate(trusted:bool,focused:bool)->Result<(),&'static str>{
    if !trusted{return Err("untrusted-window");}
    if !focused{return Err("not-focused");}
    Ok(())
}

fn wait_for_focus(mut focused:impl FnMut()->bool,limit:std::time::Duration)->bool{
    let deadline=std::time::Instant::now()+limit;
    loop{if focused(){return true;}if std::time::Instant::now()>=deadline{return false;}std::thread::sleep(std::time::Duration::from_millis(100));}
}

#[cfg(any(target_os="macos",test))]
fn check_saved_mail(slot:&str,focused:bool,read:impl FnOnce()->Result<zeroize::Zeroizing<String>,&'static str>,check:impl FnOnce(&str,&str)->Result<(),()>)->&'static str{
    if !focused{return "saved-mail-check-skipped";}
    let Some(mail)=slot.strip_prefix("mail:") else{return "saved-mail-unavailable"};
    let password=match read(){Ok(value)=>value,Err("busy")=>return "saved-mail-check-skipped",Err(_)=>return "saved-mail-unavailable"};
    if check(mail,password.as_str()).is_ok(){"saved-mail-connected"}else{"saved-mail-unavailable"}
}

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{c_char, c_int, c_void, CString};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc::{sync_channel, SyncSender};

    static BUSY: AtomicBool = AtomicBool::new(false);
    extern "C" {
        pub(super) fn AgentsToZBrowserKeychainPurge();
        pub(super) fn AgentsToZBrowserKeychainNote(reason: *const c_char);
        fn AgentsToZBrowserKeychain(origin: *const c_char, slot: *const c_char, operation: *const c_char, scope: *const c_char, deadline: u64,
            callback: extern "C" fn(*mut c_void, c_int), arg: *mut c_void);
        fn AgentsToZBrowserKeychainProfiles(verb: *const c_char, profile: *const c_char, deadline: u64,
            callback: extern "C" fn(*mut c_void, c_int, *const u8, usize), arg: *mut c_void);
        fn AgentsToZBrowserKeychainReadForUse(slot:*const c_char, expected:*const c_char,
            callback:extern "C" fn(*mut c_void,*const u8,usize),arg:*mut c_void)->c_int;
        #[cfg(feature="embedded-browser")]
        fn AgentsToZBrowserKeychainReadSiteField(origin:*const c_char, profile:*const c_char, username:c_int,
            callback:extern "C" fn(*mut c_void,*const u8,usize),arg:*mut c_void)->c_int;
        fn AgentsToZAccountLoginApprove(agent:*const c_char,label:*const c_char,origin:*const c_char,mail:*const c_char,deadline:u64,
            callback:extern "C" fn(*mut c_void,c_int),arg:*mut c_void);
    }

    extern "C" fn complete(arg: *mut c_void, result: c_int) {
        let sender = unsafe { Box::from_raw(arg.cast::<SyncSender<c_int>>()) };
        BUSY.store(false, Ordering::Release);
        let _ = sender.send(result);
    }

    pub(super) fn perform(origin: &str, slot: &str, operation: &str, scope: &str, deadline: u64) -> Result<&'static str, &'static str> {
        let origin = CString::new(origin).map_err(|_| "invalid")?;
        let slot = CString::new(slot).map_err(|_| "invalid")?;
        let operation = CString::new(operation).map_err(|_| "invalid")?;
        let scope=CString::new(scope).map_err(|_| "invalid")?;
        if BUSY.swap(true, Ordering::AcqRel) { super::note("busy"); return Err("busy"); }
        let (sender, receiver) = sync_channel(1);
        // The bridge copies both strings up front and invokes the callback exactly once.
        unsafe { AgentsToZBrowserKeychain(origin.as_ptr(), slot.as_ptr(), operation.as_ptr(), scope.as_ptr(), deadline, complete, Box::into_raw(Box::new(sender)).cast()); }
        receiver.recv().map_err(|_| "unavailable").and_then(super::bridge_result)
    }

    /// The bridge's answer to 「list」/「unlink」: a code and a bounded JSON payload (addresses and profile keys, never a value).
    extern "C" fn complete_profiles(arg: *mut c_void, result: c_int, bytes: *const u8, len: usize) {
        let sender = unsafe { Box::from_raw(arg.cast::<SyncSender<(c_int, Vec<u8>)>>()) };
        BUSY.store(false, Ordering::Release);
        let payload = if bytes.is_null() || len == 0 || len > 512 * 1024 { Vec::new() } else { unsafe { std::slice::from_raw_parts(bytes, len) }.to_vec() };
        let _ = sender.send((result, payload));
    }

    pub(super) fn profiles(operation: &str, profile: &str, deadline: u64) -> Result<(c_int, Vec<u8>), &'static str> {
        let operation = CString::new(operation).map_err(|_| "invalid")?;
        let profile = CString::new(profile).map_err(|_| "invalid")?;
        if BUSY.swap(true, Ordering::AcqRel) { super::note("busy"); return Err("busy"); }
        let (sender, receiver) = sync_channel(1);
        unsafe { AgentsToZBrowserKeychainProfiles(operation.as_ptr(), profile.as_ptr(), deadline, complete_profiles, Box::into_raw(Box::new(sender)).cast()); }
        receiver.recv().map_err(|_| "unavailable")
    }

    extern "C" fn secret_callback(arg:*mut c_void,bytes:*const u8,len:usize) {
        if arg.is_null()||bytes.is_null()||len==0||len>4096{return;}
        let output=unsafe{&mut *arg.cast::<Option<zeroize::Zeroizing<String>>>()};
        if output.is_some(){return;}
        let data=unsafe{std::slice::from_raw_parts(bytes,len)};
        if let Ok(value)=std::str::from_utf8(data){*output=Some(zeroize::Zeroizing::new(value.to_owned()));}
    }
    pub(super) fn read_for_use(slot:&str,origin:&str)->Result<zeroize::Zeroizing<String>, &'static str>{
        let slot=CString::new(slot).map_err(|_|"invalid")?;let origin=CString::new(origin).map_err(|_|"invalid")?;
        if BUSY.swap(true,Ordering::AcqRel){return Err("busy");}
        let mut secret:Option<zeroize::Zeroizing<String>>=None;
        let result=unsafe{AgentsToZBrowserKeychainReadForUse(slot.as_ptr(),origin.as_ptr(),secret_callback,(&mut secret as *mut Option<zeroize::Zeroizing<String>>).cast())};
        BUSY.store(false,Ordering::Release);
        match result{2=>secret.ok_or("unavailable"),5=>Err("missing"),6=>Err("invalid"),_=>Err("unavailable")}
    }
    #[cfg(feature="embedded-browser")]
    pub(super) fn read_site_field(origin:&str,profile:&str,username:bool)->Result<zeroize::Zeroizing<String>,&'static str>{
        let origin=CString::new(origin).map_err(|_|"invalid")?;
        let profile=CString::new(profile).map_err(|_|"invalid")?;
        if BUSY.swap(true,Ordering::AcqRel){return Err("busy");}
        let mut secret:Option<zeroize::Zeroizing<String>>=None;
        let result=unsafe{AgentsToZBrowserKeychainReadSiteField(origin.as_ptr(),profile.as_ptr(),i32::from(username),secret_callback,(&mut secret as *mut Option<zeroize::Zeroizing<String>>).cast())};
        BUSY.store(false,Ordering::Release);
        match result{2=>secret.ok_or("unavailable"),5=>Err("missing"),6=>Err("profile-not-approved"),_=>Err("unavailable")}
    }
    pub(super) fn approve_for_use(agent:&str,label:&str,origin:&str,mail:&str,deadline:u64)->Result<(), &'static str>{
        let agent=CString::new(agent).map_err(|_|"invalid")?;let label=CString::new(label).map_err(|_|"invalid")?;
        let origin=CString::new(origin).map_err(|_|"invalid")?;let mail=CString::new(mail).map_err(|_|"invalid")?;
        if BUSY.swap(true,Ordering::AcqRel){return Err("busy");}
        let (sender,receiver)=sync_channel(1);
        unsafe{AgentsToZAccountLoginApprove(agent.as_ptr(),label.as_ptr(),origin.as_ptr(),mail.as_ptr(),deadline,complete,Box::into_raw(Box::new(sender)).cast());}
        match receiver.recv().map_err(|_|"unavailable")?{2=>Ok(()),4=>Err("cancelled"),9=>Err("expired"),_=>Err("unavailable")}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn site_login_scope_accepts_global_or_exact_personal_profile_keys() {
        assert!(valid_site_scope(&["*".to_owned()]));
        assert!(valid_site_scope(&["agentstoz-browser-hub".to_owned(),"chrome-linked-2".to_owned()]));
        assert!(valid_site_scope(&["hub-profile-0123456789abcdef0123456789abcdef".to_owned()]));
        assert!(!valid_site_scope(&[]));
        assert!(!valid_site_scope(&["*".to_owned(),"chrome-linked-2".to_owned()]));
        assert!(!valid_site_scope(&["mail:someone@example.com".to_owned()]));
        assert!(!valid_site_scope(&["chrome-linked-0".to_owned()]));
    }


    #[test]
    fn profile_list_and_unlink_name_no_site_and_reach_only_site_logins() {
        for operation in ["list","unlink"] {
            assert!(operation_allowed(operation,"",false),"{operation}");
            assert!(!operation_allowed(operation,"mail:me@naver.com",false),"{operation}");
            assert!(!operation_allowed(operation,"agent:codex:host-default",false),"{operation}");
            assert!(!operation_allowed(operation,"",true),"{operation}");
            assert_eq!(operation_origin(operation,"").as_deref(),Some(""));
            assert_eq!(operation_origin(operation,"https://example.com"),None);
        }
        // Only a profile the person can delete is unlinked; never the original default profile, 「*」 or the Workroom scope.
        assert!(unlinkable_profile("hub-profile-0123456789abcdef0123456789abcdef"));
        assert!(unlinkable_profile("chrome-linked-2"));
        for key in ["agentstoz-browser-hub","*",WORKROOM_SITE_SCOPE,"hub-profile-xyz","",".."] {assert!(!unlinkable_profile(key),"{key}");}
    }

    #[test]
    fn the_profile_list_reaches_the_page_as_addresses_and_profile_keys_only() {
        let payload=br#"{"logins":[
            {"origin":"https://a.example","profiles":["*"],"username":"someone","password":"fixture-secret"},
            {"origin":"https://b.example","profiles":["hub-profile-0123456789abcdef0123456789abcdef","bad key","@workroom"]},
            {"origin":"https://c.example","profiles":null},
            {"origin":"https://d.example","profiles":[]},
            {"origin":"https://e.example","unreadable":true},
            {"origin":"http://plain.example","profiles":["*"]},
            {"origin":"mail:me@naver.com","profiles":["*"]}],"more":false}"#;
        let text=profiles_answer("list",2,payload).unwrap();
        assert!(!text.contains("fixture-secret")&&!text.contains("someone")&&!text.contains("password")&&!text.contains("username"));
        let value:serde_json::Value=serde_json::from_str(&text).unwrap();
        assert_eq!(value["state"],"listed");
        assert_eq!(value["more"],false);
        assert_eq!(value["logins"],serde_json::json!([
            {"origin":"https://a.example","profiles":["*"]},
            {"origin":"https://b.example","profiles":["hub-profile-0123456789abcdef0123456789abcdef"]},
            {"origin":"https://c.example","profiles":null},
            {"origin":"https://d.example","profiles":[]},
            {"origin":"https://e.example","unreadable":true}]));
        // Refusals before anything was read or written are failures the screen names; a broken payload is not a list.
        assert_eq!(profiles_answer("list",4,b"").unwrap(),r#"{"reason":"cancelled","state":"failed"}"#);
        assert_eq!(profiles_answer("list",2,b"not json"),Err("unavailable"));
        assert_eq!(profiles_answer("list",7,b""),Err("unavailable"));
        assert_eq!(profiles_answer("list",6,b""),Err("invalid"));
    }

    #[test]
    fn unlinking_a_profile_reports_confirmed_failed_or_unknown() {
        let read=|text:&str|serde_json::from_str::<serde_json::Value>(text).unwrap();
        let confirmed=read(&profiles_answer("unlink",1,br#"{"updated":3,"emptied":1,"failed":0}"#).unwrap());
        assert_eq!(confirmed,serde_json::json!({"state":"confirmed","updated":3,"emptied":1,"failed":0}));
        // A login that could not be read or rewritten might still name the profile: not confirmed.
        assert_eq!(read(&profiles_answer("unlink",1,br#"{"updated":2,"emptied":0,"failed":1}"#).unwrap())["state"],"unknown");
        for (code,reason) in [(4,"cancelled"),(9,"expired"),(10,"focus-lost")] {
            let failed=read(&profiles_answer("unlink",code,b"").unwrap());
            assert_eq!(failed,serde_json::json!({"state":"failed","reason":reason}));
        }
        assert_eq!(profiles_answer("unlink",1,br#"{"updated":1}"#),Err("unavailable"));
        // The two operations' codes are not interchangeable.
        assert_eq!(profiles_answer("unlink",2,br#"{"logins":[]}"#),Err("unavailable"));
        assert_eq!(profiles_answer("list",1,br#"{"updated":0,"emptied":0,"failed":0}"#),Err("unavailable"));
    }

    #[test]
    fn mail_connection_check_preserves_a_completed_save_and_never_reads_when_unfocused() {
        use std::cell::Cell;
        assert!(wait_for_focus(||true,std::time::Duration::ZERO));
        assert!(!wait_for_focus(||false,std::time::Duration::ZERO));
        let read=Cell::new(false);
        assert_eq!(check_saved_mail("mail:fixture@naver.com",false,||{read.set(true);Ok(zeroize::Zeroizing::new("fixture-password".into()))},|_,_|Ok(())),"saved-mail-check-skipped");
        assert!(!read.get());
        assert_eq!(check_saved_mail("mail:fixture@naver.com",true,||Err("unavailable"),|_,_|Ok(())),"saved-mail-unavailable");
        assert_eq!(check_saved_mail("mail:fixture@naver.com",true,||Err("busy"),|_,_|Ok(())),"saved-mail-check-skipped");
        assert_eq!(check_saved_mail("mail:fixture@naver.com",true,||Ok(zeroize::Zeroizing::new("fixture-password".into())),|mail,password|{assert_eq!(mail,"fixture@naver.com");assert_eq!(password,"fixture-password");Ok(())}),"saved-mail-connected");
        assert_eq!(check_saved_mail("mail:fixture@naver.com",true,||Ok(zeroize::Zeroizing::new("fixture-password".into())),|_,_|Err(())),"saved-mail-unavailable");
    }

    #[test]
    fn mail_verification_cannot_be_applied_to_site_or_ai_passwords() {
        assert!(operation_allowed("verify","mail:fixture@naver.com",false));
        assert!(operation_allowed("save","mail:fixture@naver.com",true));
        assert!(!operation_allowed("verify","agent:codex:host-default",false));
        assert!(!operation_allowed("verify","",false));
        assert!(!operation_allowed("save","agent:codex:host-default",true));
        assert!(!operation_allowed("remove","mail:fixture@naver.com",true));
    }

    #[cfg(target_os="macos")]
    #[test]
    fn concurrent_mail_management_is_refused_until_the_first_operation_finishes() {
        let guard=MailOperationGuard::acquire(true).unwrap();
        assert!(std::thread::spawn(||MailOperationGuard::acquire(true).is_err()).join().unwrap());
        assert!(MailOperationGuard::acquire(false).is_ok());
        drop(guard);assert!(MailOperationGuard::acquire(true).is_ok());
    }

    #[test]
    fn credentials_are_keyed_by_exact_https_origin() {
        assert_eq!(keychain_origin("https://Example.COM:443/path?token=ignore").as_deref(), Some("https://example.com"));
        assert_eq!(keychain_origin("https://accounts.example.com:8443").as_deref(), Some("https://accounts.example.com:8443"));
        assert_eq!(keychain_origin("https://예시.test").as_deref(), Some("https://xn--vv4b11d.test"));
        for address in ["http://example.com", "file:///tmp/data", "https://good.test@evil.test", "https://user:password@good.test", "https://good.test\n", "https://"] {
            assert_eq!(keychain_origin(address), None, "{address}");
        }
    }

    #[test]
    fn vault_slots_are_a_closed_shape() {
        assert_eq!(keychain_slot(None).as_deref(), Some(""));
        assert_eq!(keychain_slot(Some("")).as_deref(), Some(""));
        for slot in ["agent:codex:host-default", "agent:claude:acct_0b1c2d3e-4f50-4a1b-8c2d-3e4f5a6b7c8d", "agent:agy:host-default", "mail:me.name+tag@naver.com"] {
            assert_eq!(keychain_slot(Some(slot)).as_deref(), Some(slot), "{slot}");
        }
        for slot in ["agent:gemini:host-default", "agent:codex:acct_0B1C2D3E-4f50-4a1b-8c2d-3e4f5a6b7c8d", "agent:codex:acct_x", "agent:codex",
            "agent:codex:acct_------------------------------------", "agent:codex:acct_0b1c2d3e-4f50-0a1b-8c2d-3e4f5a6b7c8d",
            "agent:codex:acct_0b1c2d3e-4f50-4a1b-0c2d-3e4f5a6b7c8d",
            "mail:Me@naver.com", "mail:me@naver", "mail:@naver.com", "mail:a@@b.com", "mail:a b@c.com", "site:https://x.com", "mail:a@b.com\n"] {
            assert_eq!(keychain_slot(Some(slot)), None, "{slot}");
        }
    }

    #[test]
    fn viewing_saved_logins_needs_no_address_and_names_no_entry() {
        // 「저장한 로그인 보기」 with an empty address: the person picks a saved site after authenticating.
        assert!(operation_allowed("browse","",false));
        assert_eq!(operation_origin("browse","").as_deref(),Some(""));
        // It never names a site, an AI account or a mail account, and never rides on a save's mail check.
        assert_eq!(operation_origin("browse","https://example.com"),None);
        assert!(!operation_allowed("browse","agent:codex:host-default",false));
        assert!(!operation_allowed("browse","mail:me@naver.com",false));
        assert!(!operation_allowed("browse","",true));
        // Every other operation still needs an https site.
        for operation in ["save","view","remove","verify"] {
            assert_eq!(operation_origin(operation,""),None,"{operation}");
            assert_eq!(operation_origin(operation,"http://example.com"),None,"{operation}");
            assert_eq!(operation_origin(operation,"https://example.com/path").as_deref(),Some("https://example.com"),"{operation}");
        }
        // 2026-12-12: 「list」 exists now — after the same device-owner authentication, and answering addresses and profile keys
        // only (the_profile_list_reaches_the_page_as_addresses_and_profile_keys_only). Any other word is still refused.
        assert!(!operation_allowed("names","",false));
        assert!(!operation_allowed("dump","",false));
    }

    #[test]
    fn a_refused_window_names_its_reason_and_waits_briefly_for_focus() {
        assert_eq!(window_gate(false,true),Err("untrusted-window"));
        assert_eq!(window_gate(true,false),Err("not-focused"));
        assert_eq!(window_gate(true,true),Ok(()));
        // A click that activates the window is accepted once focus arrives within the grace period.
        let mut polls=0;
        assert!(wait_for_focus(||{polls+=1;polls>=3},FOCUS_GRACE));
        assert!(FOCUS_GRACE<=std::time::Duration::from_secs(2));
    }

    #[test]
    fn save_results_name_each_import_written() {
        assert_eq!(bridge_result(1), Ok("saved"));
        assert_eq!(bridge_result(1 | 16), Ok("saved-apple"));
        assert_eq!(bridge_result(1 | 32), Ok("saved-google"));
        assert_eq!(bridge_result(1 | 48), Ok("saved-apple-google"));
        assert_eq!(bridge_result(1 | 16 | 64), Ok("saved-export-failed"));
        assert_eq!(bridge_result(7), Err("unavailable"));
        assert_eq!(bridge_result(8), Ok("purged"));
        assert_eq!(bridge_result(9), Ok("expired"));
        assert_eq!(bridge_result(10), Ok("focus-lost"));
        assert_eq!(bridge_result(6), Err("invalid"));
        // Import bits never accompany another result.
        for code in [2 | 16, 3 | 32, 4 | 64, 10 | 16, 0, -1] {
            assert_eq!(bridge_result(code), Err("unavailable"), "{code}");
        }
    }

    #[test]
    fn browser_keychain_admission_allows_bundled_browser_windows_only() {
        let local = Url::parse("tauri://localhost/index.html?agentstoz-browser=1").unwrap();
        assert!(trusted_browser("agentstoz-browser", &local));
        assert!(trusted_browser("main", &local));
        // The main window's own address has an empty path.
        assert!(trusted_browser("main", &Url::parse("tauri://localhost").unwrap()));
        assert!(trusted_browser("main", &Url::parse("tauri://localhost/").unwrap()));
        for label in ["agentstoz-rooms", "voice-dock", "workroom-1", "remote"] {
            assert!(!trusted_browser(label, &local));
        }
        for page in ["https://example.com", "http://localhost:9000/", "tauri://other/index.html", "tauri://localhost/portal.html"] {
            assert!(!trusted_browser("main", &Url::parse(page).unwrap()));
        }
    }
}
