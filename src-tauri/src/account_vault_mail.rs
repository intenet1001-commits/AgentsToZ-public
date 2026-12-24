//! Native-only IMAP building blocks. They are not an exposed Tauri command or an approval by themselves.
//! Never format, log, persist, or return message bodies or credentials across the app boundary.
use std::{io::{self, Read, Write}, net::{IpAddr, SocketAddr, TcpStream, ToSocketAddrs}, time::{Duration, Instant}};
use chrono::{DateTime, Utc};
use mailparse::{MailAddr, MailHeaderMap};

const MAX_MESSAGE: usize = 64 * 1024;
const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
const MAX_CANDIDATES: usize = 32;
const MAX_TEXT: usize = 32 * 1024;
const TIMEOUT: Duration = Duration::from_secs(5);
const POLL_WINDOW: Duration = Duration::from_secs(90);
const POLL_INTERVAL: Duration = Duration::from_secs(5);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum MailError { Invalid, Unavailable, Protocol, Limit }
// Deliberately has no Debug implementation: the extracted value is secret.
pub(crate) enum MailValue { Code(zeroize::Zeroizing<String>), Link(zeroize::Zeroizing<String>) }

fn sender_domain(agent: &str) -> Option<&'static str> {
    match agent { "codex" => Some("openai.com"), "claude" => Some("anthropic.com"), "agy" => Some("google.com"), _ => None }
}
fn mail_server(address: &str) -> Option<&'static str> {
    let (local, domain) = address.split_once('@')?;
    if local.is_empty() || address.len() > 254 || address.matches('@').count() != 1 || !address.bytes().all(|b| b.is_ascii_alphanumeric() || b"@._+-".contains(&b)) { return None; }
    match domain.to_ascii_lowercase().as_str() {
        "naver.com" => Some("imap.naver.com"), "daum.net" | "hanmail.net" => Some("imap.daum.net"),
        "icloud.com" | "me.com" | "mac.com" => Some("imap.mail.me.com"),
        "gmail.com" | "googlemail.com" => Some("imap.gmail.com"), _ => None,
    }
}
fn allowed_ip(addr: SocketAddr) -> bool {
    match addr.ip() {
        IpAddr::V4(v) => !(v.is_private() || v.is_loopback() || v.is_link_local() || v.is_unspecified() || v.is_multicast() || v.is_broadcast()),
        IpAddr::V6(v) => !(v.is_loopback() || v.is_unspecified() || v.is_multicast() || v.is_unique_local() || v.is_unicast_link_local() || v.to_ipv4_mapped().is_some()),
    }
}
fn imap_password(host:&str,password:&str)->Result<zeroize::Zeroizing<String>,MailError>{
    if password.is_empty()||password.len()>4096||password.chars().any(char::is_control){return Err(MailError::Invalid);}
    // Gmail shows an app password in four groups. Check its format; the native form must request an app password.
    let value=zeroize::Zeroizing::new(if host=="imap.gmail.com"{password.chars().filter(|c|*c!=' ').collect::<String>()}else{password.to_owned()});
    if host=="imap.gmail.com"&&(value.len()!=16||!value.bytes().all(|b|b.is_ascii_alphanumeric())){return Err(MailError::Invalid);}Ok(value)
}

/// Limits bytes accepted from the server, even if it lies about literal sizes. A deadline is checked on every read.
pub(crate) struct Bounded<S> { inner: S, left: usize, deadline: Instant }
impl<S: Read> Read for Bounded<S> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() { return Ok(0); }
        if self.left == 0 || Instant::now() >= self.deadline { return Err(io::Error::new(io::ErrorKind::TimedOut, "mail limit")); }
        let len=buf.len().min(self.left); let n=self.inner.read(&mut buf[..len])?; self.left-=n; Ok(n)
    }
}
impl<S: Write> Write for Bounded<S> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> { if Instant::now()>=self.deadline {return Err(io::Error::new(io::ErrorKind::TimedOut,"mail limit"));} self.inner.write(buf) }
    fn flush(&mut self) -> io::Result<()> { self.inner.flush() }
}

/// Connect only to the fixed provider associated with the user-approved mailbox, with normal certificate validation.
/// In a future integration, password must come directly from the native Keychain after grant consumption.
pub(crate) fn connect(address: &str, password: &str, deadline: Instant) -> Result<imap::Session<Bounded<native_tls::TlsStream<TcpStream>>>, MailError> {
    let host=mail_server(address).ok_or(MailError::Invalid)?;
    let password=imap_password(host,password)?;
    let addrs=(host,993).to_socket_addrs().map_err(|_|MailError::Unavailable)?;
    let mut socket=None;
    for addr in addrs.filter(|a|allowed_ip(*a)).take(8) {
        let remaining=deadline.saturating_duration_since(Instant::now()); if remaining.is_zero(){break;}
        if let Ok(s)=TcpStream::connect_timeout(&addr,remaining.min(TIMEOUT)){socket=Some(s);break;}
    }
    let socket=socket.ok_or(MailError::Unavailable)?;
    socket.set_read_timeout(Some(TIMEOUT)).map_err(|_|MailError::Unavailable)?;
    socket.set_write_timeout(Some(TIMEOUT)).map_err(|_|MailError::Unavailable)?;
    let connector=native_tls::TlsConnector::builder().build().map_err(|_|MailError::Unavailable)?;
    let tls=connector.connect(host,socket).map_err(|_|MailError::Unavailable)?;
    login(Bounded{inner:tls,left:MAX_RESPONSE_BYTES,deadline},address,&password)
}

fn login<S: Read+Write>(stream:S, address:&str, password:&str) -> Result<imap::Session<S>,MailError> {
    let mut client=imap::Client::new(stream);
    client.read_greeting().map_err(|_|MailError::Protocol)?;
    client.login(address,password).map_err(|_|MailError::Unavailable)
}

fn trusted_from(raw:&[u8], agent:&str) -> bool {
    let Ok((headers,_))=mailparse::parse_headers(raw) else{return false};
    let from:Vec<_>=headers.iter().filter(|h|h.get_key_ref().eq_ignore_ascii_case("from")).collect();
    if from.len()!=1{return false;}
    let Ok(addresses)=mailparse::addrparse_header(from[0]) else{return false};
    if addresses.len()!=1{return false;}
    let MailAddr::Single(one)=&addresses[0] else{return false};
    if one.addr.matches('@').count()!=1{return false;}
    let Some((local,domain))=one.addr.rsplit_once('@') else{return false};
    if local.is_empty() || domain.is_empty() || !domain.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'.'||b==b'-'){return false;}
    let domain=domain.to_ascii_lowercase();
    match agent {
        "codex"=>matches!(domain.as_str(),"openai.com"|"tm.openai.com"),
        "claude"=>matches!(domain.as_str(),"anthropic.com"|"mail.anthropic.com"),
        "agy"=>matches!(domain.as_str(),"google.com"|"accounts.google.com"),
        _=>false,
    }
}

// OpenAI also sends informational notices after a new sign-in. They have the same trusted
// sender as login codes but cannot complete a login, so they must not mask an earlier challenge.
fn informational_sign_in_notice(raw:&[u8], agent:&str) -> bool {
    if agent!="codex" {return false;}
    let Ok((headers,_))=mailparse::parse_headers(raw) else{return false};
    let Some(subject)=headers.get_first_value("Subject") else{return false};
    let subject=subject.to_lowercase().replace(['-','_']," ");
    let words:Vec<_>=subject.split_whitespace().collect();
    let new=words.contains(&"new");
    let login=subject.contains("sign in")||subject.contains("log in")||subject.contains("login");
    let action=["code","verify","verification","confirm","approve","approval","authorize","authorise","authenticate","continue","complete","인증","확인","코드"].iter().any(|v|subject.contains(v));
    new&&login&&!action
}

fn extract_code(text:&str) -> Option<String> {
    let bytes=text.as_bytes(); let mut matches:Vec<(usize,&str)>=Vec::new(); let mut i=0;
    while i<bytes.len() {
        if !bytes[i].is_ascii_digit(){i+=1;continue;}
        let start=i;while i<bytes.len() && bytes[i].is_ascii_digit(){i+=1;}
        if (6..=8).contains(&(i-start)) && (start==0||bytes[start-1]!=b'-') && (i==bytes.len()||bytes[i]!=b'-') { matches.push((start,&text[start..i])); }
    }
    let mut distinct:Vec<&str>=matches.iter().map(|(_,v)|*v).collect();distinct.sort_unstable();distinct.dedup();
    if distinct.len()==1{return Some(distinct[0].to_string());}
    let near:Vec<&str>=distinct.into_iter().filter(|code|matches.iter().any(|(at,value)|{
        if value!=code{return false;}let begin=at.saturating_sub(80);let mut start=begin;while start<*at&&!text.is_char_boundary(start){start+=1;}
        let prefix=text[start..*at].to_lowercase();["code","코드","인증","verification","verify","one-time","one time","otp"].iter().any(|word|prefix.contains(word))
    })).collect();
    (near.len()==1).then(||near[0].to_string())
}

fn append_bounded(out:&mut String, text:&str) {
    let room=MAX_TEXT.saturating_sub(out.len());let mut end=room.min(text.len());
    while !text.is_char_boundary(end){end-=1;}out.push_str(&text[..end]);
}

/// Collect bounded visible text and anchor destinations without executing markup or remote content.
fn html_text(body:&str, links:&mut Vec<zeroize::Zeroizing<String>>)->zeroize::Zeroizing<String>{
    use std::cell::{Cell,RefCell};
    use html5ever::tokenizer::{BufferQueue,CharacterTokens,EndTag,StartTag,TagToken,Token,TokenSink,TokenSinkResult,Tokenizer,TokenizerOpts};
    struct Sink { text:RefCell<zeroize::Zeroizing<String>>, links:RefCell<Vec<zeroize::Zeroizing<String>>>, ignored:Cell<usize> }
    impl TokenSink for Sink {
        type Handle=();
        fn process_token(&self,token:Token,_:u64)->TokenSinkResult<()>{
            match token {
                TagToken(tag)=>{
                    let name=tag.name.as_ref();
                    if matches!(name,"script"|"style"|"head"){
                        if tag.kind==StartTag{self.ignored.set(self.ignored.get().saturating_add(1));}else if tag.kind==EndTag{self.ignored.set(self.ignored.get().saturating_sub(1));}
                    }else if self.ignored.get()==0&&name=="a"&&tag.kind==StartTag{
                        let hrefs:Vec<_>=tag.attrs.iter().filter(|a|a.name.local.as_ref()=="href").collect();
                        if hrefs.len()==1&&hrefs[0].value.len()<=8192&&self.links.borrow().len()<32{
                            self.links.borrow_mut().push(zeroize::Zeroizing::new(hrefs[0].value.to_string()));
                        }
                    }else if self.ignored.get()==0&&matches!(name,"br"|"p"|"div"|"tr"|"td"|"li"|"h1"|"h2"|"h3"){
                        append_bounded(&mut self.text.borrow_mut()," ");
                    }
                },
                CharacterTokens(text) if self.ignored.get()==0=>append_bounded(&mut self.text.borrow_mut(),text.as_ref()),
                _=>{},
            }
            TokenSinkResult::Continue
        }
    }
    let input=BufferQueue::default();input.push_back(body.into());
    let tokenizer=Tokenizer::new(Sink{text:RefCell::new(zeroize::Zeroizing::new(String::new())),links:RefCell::new(Vec::new()),ignored:Cell::new(0)},TokenizerOpts::default());
    let _=tokenizer.feed(&input);tokenizer.end();links.extend(tokenizer.sink.links.into_inner());tokenizer.sink.text.into_inner()
}

fn extract_text(part:&mailparse::ParsedMail<'_>, out:&mut String, links:&mut Vec<zeroize::Zeroizing<String>>,parts:&mut usize, html:bool) {
    if *parts>=32 || out.len()>=MAX_TEXT{return;}*parts+=1;
    if part.subparts.is_empty() && part.ctype.mimetype.eq_ignore_ascii_case(if html{"text/html"}else{"text/plain"}) {
        if let Ok(body)=part.get_body(){let body=zeroize::Zeroizing::new(body);if html{append_bounded(out,&html_text(&body,links));}else{append_bounded(out,&body);}append_bounded(out,"\n");}
    } else {for child in &part.subparts{extract_text(child,out,links,parts,html);}}
}

fn extract_value(raw:&[u8], origin:&str) -> Option<MailValue> {
    let parsed=mailparse::parse_mail(raw).ok()?;let mut text=zeroize::Zeroizing::new(parsed.headers.get_first_value("Subject").unwrap_or_default());
    if text.len()>MAX_TEXT{let mut end=MAX_TEXT;while !text.is_char_boundary(end){end-=1;}text.truncate(end);}append_bounded(&mut text," ");let mut links=Vec::new();let mut parts=0;extract_text(&parsed,&mut text,&mut links,&mut parts,false);
    parts=0;extract_text(&parsed,&mut text,&mut links,&mut parts,true);
    let mut code_text=zeroize::Zeroizing::new(String::new());
    for word in text.split_whitespace(){let candidate=word.trim_matches(|c:char|matches!(c,'<'|'>'|'"'|'\''|'('|')'|','|'.'|';'));
        if tauri::Url::parse(candidate).is_ok_and(|u|matches!(u.scheme(),"http"|"https")){if links.len()<64{links.push(zeroize::Zeroizing::new(candidate.to_owned()));}}else{append_bounded(&mut code_text,word);append_bounded(&mut code_text," ");}
    }
    if let Some(code)=extract_code(&code_text){return Some(MailValue::Code(zeroize::Zeroizing::new(code)));}
    let expected=tauri::Url::parse(origin).ok()?.origin().ascii_serialization();
    let mut selected:Option<zeroize::Zeroizing<String>>=None;
    for candidate in links {
        if let Ok(url)=tauri::Url::parse(candidate.as_str()){if url.scheme()=="https" && url.username().is_empty() && url.password().is_none() && url.origin().ascii_serialization()==expected{
            let url=zeroize::Zeroizing::new(url.to_string());if selected.as_ref().is_some_and(|v|v.as_str()!=url.as_str()){return None;}selected=Some(url);
        }}
    }
    selected.map(MailValue::Link)
}

/// Search metadata first and fetch the body of at most the newest eligible message without setting Seen.
pub(crate) fn read_once<S:Read+Write>(session:&mut imap::Session<S>,agent:&str,approved_at:i64,origin:&str) -> Result<Option<MailValue>,MailError> {
    let domain=sender_domain(agent).ok_or(MailError::Invalid)?;
    let earliest=approved_at.saturating_sub(60);
    let date=DateTime::<Utc>::from_timestamp(earliest,0).ok_or(MailError::Invalid)?.format("%d-%b-%Y").to_string();
    let search=format!("SINCE {date} FROM \"{domain}\"");
    let mut uids:Vec<u32>=session.uid_search(search).map_err(|_|MailError::Protocol)?.into_iter().collect();uids.sort_unstable_by(|a,b|b.cmp(a));uids.truncate(MAX_CANDIDATES);
    let mut newest:Option<(i64,u32,usize)>=None;
    for uid in uids {
        let fetch=session.uid_fetch(uid.to_string(),"(UID INTERNALDATE RFC822.SIZE BODY.PEEK[HEADER])").map_err(|_|MailError::Protocol)?;
        for item in fetch.iter(){if item.uid!=Some(uid){continue;}let Some(date)=item.internal_date() else{continue};let at=date.timestamp();
            let Some(size)=item.size.map(|v|v as usize) else{continue};let Some(header)=item.header() else{continue};
            if at<earliest || size>MAX_MESSAGE || header.len()>MAX_MESSAGE || !trusted_from(header,agent) || informational_sign_in_notice(header,agent){continue;}
            if newest.is_none_or(|(previous,old_uid,_)|(at,uid)>(previous,old_uid)){newest=Some((at,uid,size));}
        }
    }
    let Some((_,uid,size))=newest else{return Ok(None)};
    let fetch=session.uid_fetch(uid.to_string(),"(UID BODY.PEEK[])").map_err(|_|MailError::Protocol)?;
    for item in fetch.iter(){if item.uid!=Some(uid){continue;}let Some(body)=item.body() else{continue};
        if body.len()!=size || body.len()>MAX_MESSAGE || !trusted_from(body,agent){return Err(MailError::Limit);}
        return Ok(extract_value(body,origin));
    }
    Err(MailError::Protocol)
}

fn poll<T>(deadline:Instant,mut now:impl FnMut()->Instant,mut sleep:impl FnMut(Duration),mut attempt:impl FnMut()->Result<Option<T>,MailError>)->Result<Option<T>,MailError>{
    loop {
        if now()>=deadline{return Ok(None);}
        if let Some(value)=attempt()?{return Ok(Some(value));}
        let remaining=deadline.saturating_duration_since(now());if remaining.is_zero(){return Ok(None);}
        sleep(remaining.min(POLL_INTERVAL));
    }
}

/// Runs in the trusted app process only; the returned value must be consumed there, never sent to the sidecar.
pub(crate) fn read_until(address:&str,password:&str,agent:&str,approved_at:i64,origin:&str,grant_expiry:Instant)->Result<Option<MailValue>,MailError>{
    let deadline=(Instant::now()+POLL_WINDOW).min(grant_expiry);
    if Instant::now()>=deadline{return Err(MailError::Unavailable);}
    let session=connect(address,password,deadline)?;
    poll_session(session,agent,approved_at,origin,deadline)
}

fn poll_session<S:Read+Write>(mut session:imap::Session<S>,agent:&str,approved_at:i64,origin:&str,deadline:Instant)->Result<Option<MailValue>,MailError>{
    let result=session.select("INBOX").map_err(|_|MailError::Protocol).and_then(|_|poll(deadline,Instant::now,std::thread::sleep,||read_once(&mut session,agent,approved_at,origin)));
    // After a read error or timeout, a previous command's tagged response may still arrive. Sending
    // LOGOUT on that desynchronized connection can make imap 2.4.1 panic on the old tag. Drop it.
    if result.is_ok(){let _=session.logout();}result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::{BufRead,BufReader},net::TcpListener,sync::{Arc,Mutex},thread};

    #[test]
    fn rejects_untrusted_or_ambiguous_from_headers() {
        assert!(trusted_from(b"From: OpenAI <hello@tm.openai.com>\r\n\r\n","codex"));
        for header in [
            "From: hello@openai.com.evil.test\r\n\r\n",
            "From: hello@unlisted.openai.com\r\n\r\n",
            "From: hello@evil.test\r\nFrom: hello@openai.com\r\n\r\n",
            "From: hello@openai.com, attacker@evil.test\r\n\r\n",
            "From: OpenAI <attacker@evil.test>\r\n\r\n",
        ] { assert!(!trusted_from(header.as_bytes(),"codex")); }
    }

    #[test]
    fn code_and_links_are_bounded_unambiguous_and_origin_exact() {
        assert_eq!(extract_code("인증 코드 123456"),Some("123456".into()));
        assert_eq!(extract_code("123456 and 234567"),None);
        assert_eq!(extract_code("invoice 234567; code 123456"),Some("123456".into()));
        assert_eq!(extract_code("123456-789012"),None);
        let link=b"From: a@openai.com\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nOpen https://auth.openai.com/verify?fixture=yes";
        assert!(matches!(extract_value(link,"https://auth.openai.com"),Some(MailValue::Link(_))));
        assert!(extract_value(link,"https://other.example").is_none());
        assert!(extract_value(b"From: a@openai.com\r\nContent-Type: text/plain\r\n\r\nhttps://auth.openai.com.evil.test/", "https://auth.openai.com").is_none());
        let html=b"From: a@openai.com\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<head><style>111111</style></head><p>Verification code: <b>123</b>456</p><script>222222</script>";
        assert!(matches!(extract_value(html,"https://auth.openai.com"),Some(MailValue::Code(code)) if code.as_str()=="123456"));
        let html_link=b"From: a@openai.com\r\nContent-Type: text/html\r\n\r\n<a href='https://auth.openai.com/v/246810?x=1&amp;y=2'>Verify</a>";
        assert!(matches!(extract_value(html_link,"https://auth.openai.com"),Some(MailValue::Link(link)) if link.as_str()=="https://auth.openai.com/v/246810?x=1&y=2"));
        let numeric_link=b"Content-Type: text/plain\r\n\r\nOpen https://auth.openai.com/verify?token=246810";
        assert!(matches!(extract_value(numeric_link,"https://auth.openai.com"),Some(MailValue::Link(_))));
        let ambiguous=b"Content-Type: text/html\r\n\r\n<a href='https://auth.openai.com/one'>Verify</a><a href='https://auth.openai.com/two'>Sign in</a>";
        assert!(extract_value(ambiguous,"https://auth.openai.com").is_none());
        let phishing=b"Content-Type: text/html\r\n\r\n<a href='https://auth.openai.com@evil.test/verify'>Verify</a>";
        assert!(extract_value(phishing,"https://auth.openai.com").is_none());
    }

    #[test]
    fn approved_mail_providers_and_address_limits_are_closed() {
        assert_eq!(mail_server("person@naver.com"),Some("imap.naver.com"));
        assert_eq!(mail_server("person@icloud.com"),Some("imap.mail.me.com"));
        assert_eq!(mail_server("person@gmail.com"),Some("imap.gmail.com"));
        assert_eq!(mail_server("person@googlemail.com"),Some("imap.gmail.com"));
        assert_eq!(imap_password("imap.gmail.com","abcd efgh ijkl mnop").unwrap().as_str(),"abcdefghijklmnop");
        assert!(imap_password("imap.gmail.com","not-an-app-password").is_err());
        assert!(imap_password("imap.gmail.com","abcd\nefghijklmnop").is_err());
        assert_eq!(mail_server("person@outlook.com"),None);
        assert_eq!(mail_server("person@naver.com\r\nLOGOUT"),None);
        assert!(!allowed_ip("127.0.0.1:993".parse().unwrap()));
        assert!(!allowed_ip("192.168.1.3:993".parse().unwrap()));
        assert!(!allowed_ip("[::ffff:127.0.0.1]:993".parse().unwrap()));
    }

    #[test]
    fn openai_new_sign_in_alerts_do_not_hide_authentication_requests() {
        assert!(informational_sign_in_notice(b"From: OpenAI <security@openai.com>\r\nSubject: New sign-in to ChatGPT\r\n\r\n","codex"));
        assert!(!informational_sign_in_notice(b"From: OpenAI <security@openai.com>\r\nSubject: Your new sign-in code\r\n\r\n","codex"));
        assert!(!informational_sign_in_notice(b"From: OpenAI <security@openai.com>\r\nSubject: Verify your new login\r\n\r\n","codex"));
        assert!(!informational_sign_in_notice(b"From: OpenAI <security@openai.com>\r\nSubject: Complete your new sign-in\r\n\r\n","codex"));
        assert!(!informational_sign_in_notice(b"From: OpenAI <security@openai.com>\r\nSubject: New sign-in to ChatGPT\r\n\r\n","claude"));
    }

    #[test]
    fn polling_stops_at_deadline_and_stops_immediately_after_a_match() {
        use std::cell::Cell;
        let base=Instant::now();let elapsed=Cell::new(Duration::ZERO);let attempts=Cell::new(0);
        let result=poll(base+POLL_WINDOW,||base+elapsed.get(),|duration|elapsed.set(elapsed.get()+duration),||{attempts.set(attempts.get()+1);Ok::<_,MailError>(None::<u8>)}).unwrap();
        assert!(result.is_none());assert_eq!(elapsed.get(),POLL_WINDOW);assert_eq!(attempts.get(),18);
        elapsed.set(Duration::ZERO);attempts.set(0);
        let result=poll(base+POLL_WINDOW,||base+elapsed.get(),|duration|elapsed.set(elapsed.get()+duration),||{attempts.set(attempts.get()+1);Ok::<_,MailError>((attempts.get()==2).then_some(7))}).unwrap();
        assert_eq!(result,Some(7));assert_eq!(elapsed.get(),POLL_INTERVAL);assert_eq!(attempts.get(),2);
    }

    /// A real loopback IMAP fixture. The plaintext test stream is injected only in tests; production connects via TLS.
    #[test]
    fn imap_fetches_only_newest_eligible_body_without_marking_read() {
        let listener=TcpListener::bind("127.0.0.1:0").unwrap();let address=listener.local_addr().unwrap();
        let commands=Arc::new(Mutex::new(Vec::<String>::new()));let server_commands=commands.clone();
        let worker=thread::spawn(move||{
            let (mut stream,_)=listener.accept().unwrap();stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            stream.write_all(b"* OK fixture ready\r\n").unwrap();let mut input=BufReader::new(stream.try_clone().unwrap());
            let good="From: OpenAI <security@openai.com>\r\nSubject: Sign in code\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nYour code is 654321";
            let bad="From: security@openai.com.attacker.test\r\nSubject: decoy\r\n\r\nDecoy 111111";
            let notice="From: OpenAI <security@openai.com>\r\nSubject: New sign-in to ChatGPT\r\n\r\nYour account was accessed.";
            let mut line=String::new();
            while input.read_line(&mut line).unwrap_or(0)>0 {
                let tag=line.split_whitespace().next().unwrap_or("").to_owned();let upper=line.to_ascii_uppercase();
                if upper.contains("UID FETCH") {server_commands.lock().unwrap().push(upper.trim().to_string());}
                let response=if upper.contains(" LOGIN "){format!("{tag} OK LOGIN\r\n")}
                else if upper.contains(" SELECT "){format!("* 5 EXISTS\r\n* OK [UIDVALIDITY 1] valid\r\n{tag} OK [READ-WRITE] selected\r\n")}
                else if upper.contains(" UID SEARCH "){format!("* SEARCH 1 2 3 4 5\r\n{tag} OK search\r\n")}
                else if upper.contains(" UID FETCH "){
                    let uid:usize=upper.split_whitespace().skip_while(|s|*s!="FETCH").nth(1).unwrap().parse().unwrap();
                    let msg=if uid==5{notice}else if uid==4{bad}else{good};let at=if uid==3 || uid==1{"16-Nov-2026 00:00:00 +0000"}else{"17-Nov-2026 00:00:00 +0000"};
                    if upper.contains("BODY.PEEK[HEADER]") {let end=msg.find("\r\n\r\n").unwrap()+4;let head=&msg[..end];
                        format!("* {uid} FETCH (UID {uid} INTERNALDATE \"{at}\" RFC822.SIZE {} BODY[HEADER] {{{}}}\r\n{head})\r\n{tag} OK fetch\r\n",msg.len(),head.len())
                    }else {assert_eq!(uid,2);format!("* {uid} FETCH (UID {uid} BODY[] {{{}}}\r\n{msg})\r\n{tag} OK fetch\r\n",msg.len())}
                } else if upper.contains(" LOGOUT"){format!("* BYE bye\r\n{tag} OK logout\r\n")}
                else {format!("{tag} BAD unexpected\r\n")};
                stream.write_all(response.as_bytes()).unwrap();line.clear();
            }
        });
        let stream=TcpStream::connect(address).unwrap();stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let mut session=login(stream,"fixture@naver.com","fixture-password").unwrap();
        let at=DateTime::parse_from_rfc3339("2026-11-17T00:00:00Z").unwrap().timestamp();
        session.select("INBOX").unwrap();
        assert!(matches!(read_once(&mut session,"codex",at,"https://auth.openai.com"),Ok(Some(MailValue::Code(value))) if value.as_str()=="654321"));
        let _=session.logout();drop(session);worker.join().unwrap();
        let commands=commands.lock().unwrap();let bodies:Vec<_>=commands.iter().filter(|s|s.contains("BODY.PEEK[]")).collect();
        assert_eq!(bodies.len(),1);assert!(bodies[0].contains("UID FETCH 2 "));assert!(commands.iter().all(|s|!s.contains("BODY[]")));
    }

    #[test]
    fn imap_protocol_failure_drops_session_without_sending_another_command() {
        let listener=TcpListener::bind("127.0.0.1:0").unwrap();let address=listener.local_addr().unwrap();
        let worker=thread::spawn(move||{
            let (mut stream,_)=listener.accept().unwrap();stream.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
            stream.write_all(b"* OK fixture ready\r\n").unwrap();let mut input=BufReader::new(stream.try_clone().unwrap());let mut line=String::new();
            input.read_line(&mut line).unwrap();let tag=line.split_whitespace().next().unwrap();stream.write_all(format!("{tag} OK LOGIN\r\n").as_bytes()).unwrap();line.clear();
            input.read_line(&mut line).unwrap();let tag=line.split_whitespace().next().unwrap();stream.write_all(format!("* 0 EXISTS\r\n{tag} OK selected\r\n").as_bytes()).unwrap();line.clear();
            input.read_line(&mut line).unwrap();assert!(line.contains("UID SEARCH"));let tag=line.split_whitespace().next().unwrap();
            stream.write_all(format!("* malformed fixture response\r\n{tag} OK search\r\n").as_bytes()).unwrap();line.clear();
            // EOF is expected. Sending LOGOUT would encounter the unread old tag and panic.
            let _=input.read_line(&mut line);assert!(!line.to_ascii_uppercase().contains("LOGOUT"));
        });
        let stream=TcpStream::connect(address).unwrap();stream.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        let session=login(stream,"fixture@naver.com","fixture-password").unwrap();
        let at=DateTime::parse_from_rfc3339("2026-11-17T00:00:00Z").unwrap().timestamp();
        assert!(matches!(poll_session(session,"codex",at,"https://auth.openai.com",Instant::now()+Duration::from_secs(5)),Err(MailError::Protocol)));
        worker.join().unwrap();
    }
}
