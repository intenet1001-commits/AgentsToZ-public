//! 「이 프로필에 로그인 저장」 — the mark a person's own sign-in leaves on a tab (2026-12-20). Pure rules: no CEF types.
//!
//! A tab is marked when the person, holding it, typed on an https page and that page then sent its form (a POST
//! navigation of the main frame — a form submit; a script cannot navigate the top frame with POST any other way).
//! The mark is the sending page's origin only. No field name, value or request body is read: the person types the
//! login again in the native save window, so the password never passes through this engine's status or the WebView.
//! Logins that never navigate (fetch-based, e.g. Google) leave no mark; the keychain panel still saves them by hand.

/// The origin to offer saving for, or none. `from` is the page that sent the form, `to` where it goes.
pub fn submitted_sign_in(method:&str,from:&str,to:&str,human:bool,typed:bool,protected:bool)->Option<String>{
    if !human||!typed||protected||!method.eq_ignore_ascii_case("POST"){return None;}
    let from=url::Url::parse(from).ok()?;let to=url::Url::parse(to).ok()?;
    if from.scheme()!="https"||to.scheme()!="https"||from.host_str().is_none()||!from.username().is_empty()||from.password().is_some(){return None;}
    let origin=from.origin().ascii_serialization();
    (origin.len()<=300).then_some(origin)
}

#[cfg(test)]
mod tests{
    use super::submitted_sign_in;
    #[test]
    fn a_person_s_typed_https_form_post_marks_the_sending_origin(){
        assert_eq!(submitted_sign_in("POST","https://nid.naver.com/nidlogin.login?mode=form","https://nid.naver.com/nidlogin.login",true,true,false).as_deref(),Some("https://nid.naver.com"));
        assert_eq!(submitted_sign_in("post","https://auth.example.com:8443/in","https://app.example.com/",true,true,false).as_deref(),Some("https://auth.example.com:8443"));
    }
    #[test]
    fn nothing_else_marks_a_tab(){
        let ok=("POST","https://nid.naver.com/login","https://nid.naver.com/done");
        assert!(submitted_sign_in("GET",ok.1,ok.2,true,true,false).is_none(),"a search form or link");
        assert!(submitted_sign_in(ok.0,ok.1,ok.2,false,true,false).is_none(),"the AI holds the tab");
        assert!(submitted_sign_in(ok.0,ok.1,ok.2,true,false,false).is_none(),"the person typed nothing on that page");
        assert!(submitted_sign_in(ok.0,ok.1,ok.2,true,true,true).is_none(),"a protected (credential-filled) profile");
        assert!(submitted_sign_in(ok.0,"http://nid.naver.com/login",ok.2,true,true,false).is_none());
        assert!(submitted_sign_in(ok.0,ok.1,"http://nid.naver.com/done",true,true,false).is_none());
        assert!(submitted_sign_in(ok.0,"https://u:p@nid.naver.com/login",ok.2,true,true,false).is_none());
        assert!(submitted_sign_in(ok.0,"about:blank",ok.2,true,true,false).is_none());
        assert!(submitted_sign_in(ok.0,"data:text/html,x",ok.2,true,true,false).is_none());
    }
}
