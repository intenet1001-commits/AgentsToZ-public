//! In-process authorization state. No Tauri command may issue a grant without the native approval flow.
//! A grant contains metadata only; credentials and verification codes never enter this table.
use std::{collections::HashMap, sync::Mutex, time::{Duration, Instant, SystemTime, UNIX_EPOCH}};

const TTL: Duration = Duration::from_secs(600);
const MAX_GRANTS: usize = 128;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Binding {
    pub session: String,
    pub target: String,
    pub agent: String,
    pub account: String,
    pub mail_address: Option<String>,
}

impl Binding {
    pub(crate) fn valid(&self) -> bool {
        fn safe_id(id: &str) -> bool {
            (8..=160).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        }
        safe_id(&self.session) && safe_id(&self.target) && origin_for_agent(&self.agent).is_some()
            && crate::browser_keychain::keychain_slot(Some(&format!("agent:{}:{}", self.agent, self.account))).is_some()
            && self.mail_address.as_ref().is_none_or(|m| crate::browser_keychain::keychain_slot(Some(&format!("mail:{m}"))).is_some())
    }
}

fn label_valid(label:&str)->bool{
    !label.is_empty() && label.trim()==label && label.chars().count()<=64 && !label.chars().any(|c|c.is_control()||matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
}
fn deadline_valid(deadline:u64,now:u64)->bool{deadline>now&&deadline<=now.saturating_add(600_000)}

/// This deliberately remains an internal building block until the Workroom card is wired to it.
pub(crate) fn approve(binding:Binding,label:String,deadline:u64,registry:&GrantRegistry,
    native:impl FnOnce(&str,&str,&str,Option<&str>,u64)->Result<(), &'static str>,now:impl Fn()->u64)->Result<String,&'static str>{
    if !binding.valid()||!label_valid(&label)||!deadline_valid(deadline,now()){return Err("invalid");}
    let origin=origin_for_agent(&binding.agent).ok_or("invalid")?;
    native(&binding.agent,&label,origin,binding.mail_address.as_deref(),deadline)?;
    if !deadline_valid(deadline,now()){return Err("expired");}
    registry.issue(binding).map_err(|_|"unavailable")
}

fn local_main(window:&tauri::WebviewWindow)->bool{
    let Ok(url)=window.url() else{return false};
    window.label()=="main" && crate::browser_keychain::bundled_app_page(&url) && window.is_focused().unwrap_or(false)
}

#[tauri::command]
pub(crate) async fn account_vault_approve(window:tauri::WebviewWindow,registry:tauri::State<'_,std::sync::Arc<GrantRegistry>>,
    session_id:String,target_id:String,agent:String,account_id:String,account_label:String,mail_address:Option<String>,expires_at_ms:u64)->Result<serde_json::Value,&'static str>{
    if !local_main(&window){return Err("unavailable");}
    let registry=registry.inner().clone();
    let binding=Binding{session:session_id,target:target_id,agent,account:account_id,mail_address};
    tauri::async_runtime::spawn_blocking(move||{
        let now=||SystemTime::now().duration_since(UNIX_EPOCH).map_or(u64::MAX,|v|u64::try_from(v.as_millis()).unwrap_or(u64::MAX));
        let token=approve(binding,account_label,expires_at_ms,&registry,|agent,label,origin,mail,deadline|{
            crate::browser_keychain::approve_for_use(agent,label,origin,mail,deadline)?;
            if !local_main(&window){return Err("cancelled");}Ok(())
        },now)?;
        Ok(serde_json::json!({"state":"approved","grantId":token}))
    }).await.map_err(|_|"unavailable")?
}

pub(crate) fn origin_for_agent(agent: &str) -> Option<&'static str> {
    match agent { "codex" => Some("https://auth.openai.com"), "claude" => Some("https://claude.ai"), "agy" => Some("https://accounts.google.com"), _ => None }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Use { Password, MailCode }
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Refusal { Invalid, Expired, Used, WrongOrigin, WrongField, Capacity, Unavailable }

struct Grant { binding: Binding, expires: Instant, approved_at: i64, password: bool, mail: bool }
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Permit { pub approved_at: i64, pub expires: Instant, pub mail_address: Option<String> }

/// The caller must perform native, identity-bound user approval before calling `issue`.
/// Consumption is atomic and happens before secret access; an uncertain operation is never replayed.
#[derive(Default)]
pub(crate) struct GrantRegistry { grants: Mutex<HashMap<String, Grant>> }

impl GrantRegistry {
    pub(crate) fn check(&self,id:&str,binding:&Binding,kind:Use)->Result<(),Refusal>{
        let mut grants=self.grants.lock().map_err(|_|Refusal::Unavailable)?;
        let grant=grants.get(id).ok_or(Refusal::Invalid)?;
        if &grant.binding!=binding{return Err(Refusal::Invalid);}
        if grant.expires<=Instant::now(){grants.remove(id);return Err(Refusal::Expired);}
        if !match kind{Use::Password=>grant.password,Use::MailCode=>grant.mail}{return Err(Refusal::Used);}
        Ok(())
    }
    pub(crate) fn issue(&self, binding: Binding) -> Result<String, Refusal> {
        let mut random = [0u8; 32];
        getrandom::fill(&mut random).map_err(|_| Refusal::Unavailable)?;
        let id: String = random.iter().map(|b| format!("{b:02x}")).collect();
        let approved_at=SystemTime::now().duration_since(UNIX_EPOCH).map_err(|_|Refusal::Unavailable)?.as_secs().try_into().map_err(|_|Refusal::Unavailable)?;
        self.issue_at(binding, id, Instant::now(), approved_at)
    }

    fn issue_at(&self, binding: Binding, id: String, now: Instant, approved_at:i64) -> Result<String, Refusal> {
        if !binding.valid() || id.len() != 64 || !id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) { return Err(Refusal::Invalid); }
        let mut grants = self.grants.lock().map_err(|_| Refusal::Unavailable)?;
        grants.retain(|_, g| g.expires > now);
        if grants.contains_key(&id) { return Err(Refusal::Unavailable); }
        // A new approval for one account replaces any old approval, even in another session.
        grants.retain(|_, g| g.binding.agent != binding.agent || g.binding.account != binding.account);
        if grants.len() >= MAX_GRANTS { return Err(Refusal::Capacity); }
        let mail=binding.mail_address.is_some();
        grants.insert(id.clone(), Grant { binding, expires: now + TTL, approved_at, password: true, mail });
        Ok(id)
    }

    pub(crate) fn consume(&self, id: &str, binding: &Binding, kind: Use, address: &str, field_ok: bool) -> Result<Permit, Refusal> {
        self.consume_at(id, binding, kind, address, field_ok, Instant::now())
    }

    fn consume_at(&self, id: &str, binding: &Binding, kind: Use, address: &str, field_ok: bool, now: Instant) -> Result<Permit, Refusal> {
        let mut grants = self.grants.lock().map_err(|_| Refusal::Unavailable)?;
        let grant = grants.get_mut(id).ok_or(Refusal::Invalid)?;
        if &grant.binding != binding { return Err(Refusal::Invalid); }
        if grant.expires <= now { grants.remove(id); return Err(Refusal::Expired); }
        let origin = tauri::Url::parse(address).ok().filter(|u| u.scheme() == "https" && u.username().is_empty() && u.password().is_none())
            .map(|u| u.origin().ascii_serialization());
        if origin.as_deref() != origin_for_agent(&binding.agent) { grants.remove(id); return Err(Refusal::WrongOrigin); }
        if !field_ok { grants.remove(id); return Err(Refusal::WrongField); }
        let available = match kind { Use::Password => &mut grant.password, Use::MailCode => &mut grant.mail };
        if !*available { return Err(Refusal::Used); }
        *available = false;
        Ok(Permit { approved_at: grant.approved_at, expires: grant.expires, mail_address: grant.binding.mail_address.clone() })
    }

    pub(crate) fn revoke(&self, id: &str) {
        if let Ok(mut grants) = self.grants.lock() { grants.remove(id); }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Barrier};
    fn binding() -> Binding { Binding { session: "session_123".into(), target: "project_123".into(), agent: "codex".into(), account: "host-default".into(), mail_address: Some("fixture@naver.com".into()) } }
    fn id() -> String { "a".repeat(64) }
    #[test]
    fn approval_is_bound_and_each_kind_is_consumed_once() {
        let store = GrantRegistry::default(); let now = Instant::now(); let b = binding();
        store.issue_at(b.clone(), id(), now, 1000).unwrap();
        let mut other = b.clone(); other.session = "session_456".into();
        assert_eq!(store.consume_at(&id(), &other, Use::Password, "https://auth.openai.com/login", true, now), Err(Refusal::Invalid));
        let permit=store.consume_at(&id(), &b, Use::Password, "https://auth.openai.com/login", true, now).unwrap();
        assert_eq!(permit.approved_at, 1000); assert_eq!(permit.mail_address.as_deref(), Some("fixture@naver.com"));
        assert_eq!(store.consume_at(&id(), &b, Use::Password, "https://auth.openai.com/", true, now), Err(Refusal::Used));
        assert!(store.consume_at(&id(), &b, Use::MailCode, "https://auth.openai.com/", true, now).is_ok());
        assert_eq!(store.consume_at(&id(), &b, Use::MailCode, "https://auth.openai.com/", true, now), Err(Refusal::Used));
    }
    #[test]
    fn wrong_origin_or_field_revokes_every_use_and_expiry_is_monotonic() {
        let store = GrantRegistry::default(); let now = Instant::now(); let b = binding();
        store.issue_at(b.clone(), id(), now, 1000).unwrap();
        assert_eq!(store.consume_at(&id(), &b, Use::Password, "https://auth.openai.com.evil.test/", true, now), Err(Refusal::WrongOrigin));
        assert_eq!(store.consume_at(&id(), &b, Use::MailCode, "https://auth.openai.com/", true, now), Err(Refusal::Invalid));
        store.issue_at(b.clone(), id(), now, 1000).unwrap();
        assert_eq!(store.consume_at(&id(), &b, Use::Password, "https://auth.openai.com/", false, now), Err(Refusal::WrongField));
        assert_eq!(store.consume_at(&id(), &b, Use::Password, "https://auth.openai.com/", true, now), Err(Refusal::Invalid));
        store.issue_at(b.clone(), id(), now, 1000).unwrap();
        assert_eq!(store.consume_at(&id(), &b, Use::Password, "https://auth.openai.com/", true, now + TTL), Err(Refusal::Expired));
    }
    #[test]
    fn simultaneous_consumers_cannot_both_use_one_grant() {
        let store = Arc::new(GrantRegistry::default()); let now = Instant::now(); let b = binding();
        store.issue_at(b.clone(), id(), now, 1000).unwrap(); let barrier = Arc::new(Barrier::new(3));
        let workers: Vec<_> = (0..2).map(|_| { let store=store.clone(); let barrier=barrier.clone(); let b=b.clone(); std::thread::spawn(move || { barrier.wait(); store.consume_at(&id(), &b, Use::Password, "https://auth.openai.com/", true, now) }) }).collect();
        barrier.wait(); let results: Vec<_> = workers.into_iter().map(|w| w.join().unwrap()).collect();
        assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
        assert_eq!(results.iter().filter(|r| **r == Err(Refusal::Used)).count(), 1);
    }
    #[test]
    fn random_ids_are_unpredictable_shape_and_reapproval_revokes_old_grant() {
        let store=GrantRegistry::default(); let b=binding(); let old=store.issue(b.clone()).unwrap();
        assert_eq!(old.len(),64);assert!(old.bytes().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        let new=store.issue(b.clone()).unwrap();assert_ne!(old,new);
        assert_eq!(store.consume(&old,&b,Use::Password,"https://auth.openai.com/",true),Err(Refusal::Invalid));
        store.revoke(&new);assert_eq!(store.consume(&new,&b,Use::Password,"https://auth.openai.com/",true),Err(Refusal::Invalid));
    }
    #[test]
    fn mailbox_is_bound_at_approval_and_cannot_be_swapped() {
        let store=GrantRegistry::default();let now=Instant::now();let b=binding();
        store.issue_at(b.clone(),id(),now,1000).unwrap();
        let mut changed=b.clone();changed.mail_address=Some("other@naver.com".into());
        assert!(matches!(store.consume_at(&id(),&changed,Use::MailCode,"https://auth.openai.com/",true,now),Err(Refusal::Invalid)));
        assert_eq!(store.consume_at(&id(),&b,Use::MailCode,"https://auth.openai.com/",true,now).unwrap().mail_address,b.mail_address);
        let mut no_mail=b;no_mail.mail_address=None;
        store.issue_at(no_mail.clone(),"b".repeat(64),now,1000).unwrap();
        assert!(matches!(store.consume_at(&"b".repeat(64),&no_mail,Use::MailCode,"https://auth.openai.com/",true,now),Err(Refusal::Used)));
    }
    #[test]
    fn approval_never_issues_on_cancel_expiry_or_unsafe_identity(){
        let store=GrantRegistry::default();let b=binding();
        assert_eq!(approve(b.clone(),"fixture".into(),2000,&store,|_,_,_,_,_|Err("cancelled"),||1000),Err("cancelled"));
        assert_eq!(approve(b.clone(),"fixture".into(),2000,&store,|_,_,_,_,_|Ok(()),||2000),Err("invalid"));
        let calls=std::cell::Cell::new(0);
        assert_eq!(approve(b.clone(),"fixture".into(),2000,&store,|_,_,_,_,_|Ok(()),||{calls.set(calls.get()+1);if calls.get()==1{1000}else{2000}}),Err("expired"));
        assert_eq!(approve(b.clone(),"bad\nlabel".into(),2000,&store,|_,_,_,_,_|Ok(()),||1000),Err("invalid"));
        assert_eq!(approve(b.clone(),"bad\u{202e}label".into(),2000,&store,|_,_,_,_,_|Ok(()),||1000),Err("invalid"));
        let token=approve(b,"fixture".into(),2000,&store,|agent,label,origin,mail,_|{assert_eq!((agent,label,origin,mail),("codex","fixture","https://auth.openai.com",Some("fixture@naver.com")));Ok(())},||1000).unwrap();
        assert_eq!(token.len(),64);
    }
}
