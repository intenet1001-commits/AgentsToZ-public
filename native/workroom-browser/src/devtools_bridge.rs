//! Private DevTools link (protocol v1). CEF runs with remote debugging disabled; CDP reaches it only over a Unix socket
//! inherited by the sidecar, and only through child sessions this module attached to one view's own target.
//! Possession of the inherited endpoint is the authority: no port, socket path or token exists.
//! The router and codec below are pure (no CEF types) so they unit-test without an engine.
use serde_json::{json,Map,Value};
use std::{borrow::Cow,cell::RefCell,collections::{BTreeMap,HashMap,HashSet},io::{Read,Write},net::Shutdown,os::unix::net::UnixStream,sync::{Arc,Condvar,Mutex,atomic::{AtomicBool,AtomicU64,AtomicUsize,Ordering},mpsc::{self,SyncSender}},time::{Duration,Instant}};

pub const MAX_FRAME:usize=4<<20;
const MAX_INT:u64=(1<<31)-1;
const WRITE_QUEUE:usize=512;
// Queue slots only control frames (attached, refused, targets, closed) may use: >= 48 channel closes + 16 requests.
const CONTROL_RESERVE:usize=64;
// One channel's share of the write queue. A page flooding events while the sidecar is busy ends only its own channel.
const CHANNEL_QUEUE:usize=256;
// Frames decoded but not yet handled on the UI thread; the reader stops reading beyond this (back-pressure).
const IN_FLIGHT:usize=128;
const CHANNELS_PER_VIEW:usize=4;
const CHANNELS_TOTAL:usize=48;
const PENDING_PER_CHANNEL:usize=32;
// Auto-attached frames/workers per channel; a page beyond this closes its channel instead of growing without bound.
const SESSIONS_PER_CHANNEL:usize=256;
// Timed-out attaches kept so a late success can still be detached.
const ORPHANS:usize=64;
const MAX_TRACKED_DETACHES:usize=256;
const FIRST_NATIVE_ID:i32=1_000_000;
const ATTACH_DEADLINE:Duration=Duration::from_secs(5);
// One Workroom holds up to 16 native tabs (lib.rs TABS_PER_WORKROOM). At 6 its 7th..16th tab could never be listed, so
// never attached: an AI background tab (F11) opened past the 6th would be unreachable. Equal to the native tab limit.
const MAX_TARGETS:usize=16;
const MAX_URL:usize=8192;
const ALLOWED:&[&str]=&["Runtime.evaluate","Runtime.enable","Runtime.getProperties","Runtime.releaseObjectGroup","Runtime.addBinding","Page.enable","Page.getFrameTree","Page.createIsolatedWorld","Page.addScriptToEvaluateOnNewDocument","Page.navigate","Page.handleJavaScriptDialog","Page.getLayoutMetrics","Page.captureScreenshot","DOM.describeNode","Input.dispatchKeyEvent","Input.insertText","Input.dispatchMouseEvent","Target.setAutoAttach","Target.detachFromTarget","DOM.setFileInputFiles",DOWNLOAD];
/// Not CDP: the one host command the native browser answers itself (lib.rs `approved_download`). The person approved this
/// one file in the browser bar; the host names the address and the place it lands.
const DOWNLOAD:&str="AgentsToZ.download";
const MAX_PATH:usize=4096;
/// A file path the host names: absolute, bounded, no NUL and no `..` segment.
pub(crate) fn plain_path(p:&str)->bool{p.starts_with('/')&&p.len()<=MAX_PATH&&!p.contains('\0')&&!p.split('/').any(|part|part=="..")}
const NOT_ALLOWED:&str="Method not allowed by AgentsToZ.";
const NOT_MINE:&str="Session is not part of this channel.";

// ---- Codec -------------------------------------------------------------------------------------------------------

#[derive(Debug,PartialEq)]
/// `Open`/`Close` (F11): an AI background tab of this Workroom, opened hidden or closed by its target (lib.rs `agent_open`).
/// `anchor` (「탭 빌려주기」): the lent tab's target a lease's own link names. An anchored `attach` reaches only views of that
/// lease, an anchored `open` opens the AI tab beside that tab and lends it with it, an anchored `close` closes only that
/// lease's AI tab. Frames without it keep the frame model's meaning (both shapes are exact; `open` names it `target`).
pub(crate) enum Inbound{Attach{req:u32,workroom:String,target:String,anchor:Option<String>},List{req:u32,workroom:String},Send{ch:u32,msg:Map<String,Value>},Detach{ch:u32},Open{req:u32,workroom:String,anchor:Option<String>},Close{req:u32,workroom:String,target:String,anchor:Option<String>}}
fn exact(o:&Map<String,Value>,keys:&[&str])->bool{o.len()==keys.len()&&keys.iter().all(|k|o.contains_key(*k))}
fn int(v:Option<&Value>)->Option<u32>{v.and_then(Value::as_u64).filter(|n|(1..=MAX_INT).contains(n)).map(|n|n as u32)}
fn string(o:&mut Map<String,Value>,key:&str)->Result<String,()>{match o.remove(key){Some(Value::String(s))=>Ok(s),_=>Err(())}}
/// An optional string key: absent, or a string (anything else closes the link).
fn optional(o:&mut Map<String,Value>,key:&str)->Result<Option<String>,()>{if o.contains_key(key){string(o,key).map(Some)}else{Ok(None)}}
/// Exactly `keys`, or exactly `keys` plus `extra`.
fn exact_or(o:&Map<String,Value>,keys:&[&str],extra:&str)->bool{exact(o,keys)||o.len()==keys.len()+1&&o.contains_key(extra)&&keys.iter().all(|k|o.contains_key(*k))}
/// `[A-Za-z0-9._:-]{1,160}`: workroom, target and session identifiers on the wire.
pub(crate) fn token(s:&str)->bool{(1..=160).contains(&s.len())&&s.bytes().all(|b|b.is_ascii_alphanumeric()||matches!(b,b'.'|b'_'|b':'|b'-'))}
fn command(v:Value)->Result<Map<String,Value>,()>{
 let Value::Object(m)=v else{return Err(())};
 let keys=m.keys().all(|k|matches!(k.as_str(),"id"|"method"|"params"|"sessionId"));
 if !keys||int(m.get("id")).is_none()||!m.get("method").is_some_and(Value::is_string)||!m.get("sessionId").is_some_and(Value::is_string)||m.get("params").is_some_and(|p|!p.is_object()){return Err(());}
 Ok(m)
}
/// Any structural violation closes the whole link: the peer is trusted code, so a malformed frame means it is not.
/// Well-typed identifiers that fail their pattern are refused (`invalid-request`) by the handler instead.
pub(crate) fn decode(payload:&[u8])->Result<Inbound,()>{
 if !(2..=MAX_FRAME).contains(&payload.len()){return Err(());}
 let text=std::str::from_utf8(payload).map_err(|_|())?;
 let Value::Object(mut o)=serde_json::from_str::<Value>(text).map_err(|_|())? else{return Err(())};
 if o.get("v")!=Some(&json!(1)){return Err(());}
 let t=o.get("t").and_then(Value::as_str).unwrap_or("").to_string();
 match t.as_str(){
  "attach" if exact_or(&o,&["v","t","req","workroom","target"],"anchor")=>{let req=int(o.get("req")).ok_or(())?;Ok(Inbound::Attach{req,workroom:string(&mut o,"workroom")?,target:string(&mut o,"target")?,anchor:optional(&mut o,"anchor")?})},
  "list" if exact(&o,&["v","t","req","workroom"])=>{let req=int(o.get("req")).ok_or(())?;Ok(Inbound::List{req,workroom:string(&mut o,"workroom")?})},
  "send" if exact(&o,&["v","t","ch","msg"])=>{let ch=int(o.get("ch")).ok_or(())?;Ok(Inbound::Send{ch,msg:command(o.remove("msg").unwrap_or(Value::Null))?})},
  "detach" if exact(&o,&["v","t","ch"])=>Ok(Inbound::Detach{ch:int(o.get("ch")).ok_or(())?}),
  "open" if exact_or(&o,&["v","t","req","workroom"],"target")=>{let req=int(o.get("req")).ok_or(())?;Ok(Inbound::Open{req,workroom:string(&mut o,"workroom")?,anchor:optional(&mut o,"target")?})},
  "close" if exact_or(&o,&["v","t","req","workroom","target"],"anchor")=>{let req=int(o.get("req")).ok_or(())?;Ok(Inbound::Close{req,workroom:string(&mut o,"workroom")?,target:string(&mut o,"target")?,anchor:optional(&mut o,"anchor")?})},
  _=>Err(()),
 }
}
fn frame(v:Value)->Vec<u8>{serde_json::to_vec(&v).unwrap_or_default()}
fn attached(req:u32,ch:u32,session:&str)->Vec<u8>{frame(json!({"v":1,"t":"attached","req":req,"ch":ch,"sessionId":session}))}
fn refused(req:u32,code:&str)->Vec<u8>{frame(json!({"v":1,"t":"refused","req":req,"code":code}))}
/// The AI background tab an `open` made or a `close` closed, by its native tab name (`ai<n>`).
fn tab_reply(req:u32,tab:&str)->Vec<u8>{frame(json!({"v":1,"t":"tab","req":req,"tab":tab}))}
fn closed(ch:u32,reason:&str)->Vec<u8>{frame(json!({"v":1,"t":"closed","ch":ch,"reason":reason}))}
// Moves the message into the frame: a screenshot reply can be megabytes.
fn msg(ch:u32,message:Value)->Vec<u8>{let mut m=Map::new();m.insert("v".into(),json!(1));m.insert("t".into(),json!("msg"));m.insert("ch".into(),json!(ch));m.insert("msg".into(),message);frame(Value::Object(m))}
fn wrap(ch:u32,parts:&[&[u8]])->Vec<u8>{
 let mut f=Vec::with_capacity(parts.iter().map(|p|p.len()).sum::<usize>()+48);f.extend_from_slice(br#"{"v":1,"t":"msg","ch":"#);f.extend_from_slice(ch.to_string().as_bytes());f.extend_from_slice(br#","msg":"#);
 for p in parts{f.extend_from_slice(p);}f.push(b'}');f
}
// Events are forwarded byte-for-byte (already validated as one JSON object) instead of being re-serialized.
fn raw_msg(ch:u32,raw:&[u8])->Vec<u8>{wrap(ch,&[raw])}
/// A bridged reply with the sidecar's original id. Chromium writes the id first, so only that number is rewritten and the
/// rest goes byte-for-byte: page text may hold lone surrogates that serde cannot re-encode (the sidecar's JSON.parse can).
fn reply_msg(ch:u32,orig:u32,id:i32,raw:&[u8],mut message:Map<String,Value>)->Vec<u8>{
 match raw.strip_prefix(format!(r#"{{"id":{id}"#).as_bytes()).filter(|rest|matches!(rest.first(),Some(b','|b'}'))){
  Some(rest)=>wrap(ch,&[br#"{"id":"#,orig.to_string().as_bytes(),rest]),
  None=>{message.insert("id".into(),json!(orig));msg(ch,Value::Object(message))},
 }
}
/// Chromium escapes every non-ASCII UTF-16 unit, so page text cut inside a pair (or `window.name='\uD800'`) arrives as a
/// lone `\ud800`, which serde refuses. For parsing only, each unpaired surrogate escape becomes `\ufffd` (same length).
fn tolerant(raw:&[u8])->Cow<'_,[u8]>{
 let unit=|at:usize|->Option<u16>{let e=raw.get(at..at+6)?;if !e.starts_with(b"\\u")||!e[2..].iter().all(u8::is_ascii_hexdigit){return None;}u16::from_str_radix(std::str::from_utf8(&e[2..]).ok()?,16).ok()};
 let (mut fixed,mut i)=(None::<Vec<u8>>,0);
 while i<raw.len(){
  if raw[i]!=b'\\'{i+=1;continue;}
  i+=match unit(i){
   Some(0xD800..=0xDBFF) if unit(i+6).is_some_and(|low|(0xDC00..=0xDFFF).contains(&low))=>12,
   Some(0xD800..=0xDFFF)=>{fixed.get_or_insert_with(||raw.to_vec())[i+2..i+6].copy_from_slice(b"fffd");6},
   Some(_)=>6,
   None=>2,
  };
 }
 fixed.map_or(Cow::Borrowed(raw),Cow::Owned)
}
/// Chromium appends a flattened child session's id as the last key of each of its messages: `,"sessionId":"<id>"}`.
fn child_message(raw:&[u8])->bool{
 const KEY:&[u8]=br#","sessionId":""#;
 let Some(body)=raw.strip_suffix(b"\"}") else{return false};let tail=&body[body.len().saturating_sub(KEY.len()+160)..];
 tail.windows(KEY.len()).rposition(|w|w==KEY).is_some_and(|at|std::str::from_utf8(&tail[at+KEY.len()..]).is_ok_and(token))
}
fn error(ch:u32,id:u32,code:i32,message:&str)->Vec<u8>{msg(ch,json!({"id":id,"error":{"code":code,"message":message}}))}
fn clip(s:&str,max:usize)->&str{if s.len()<=max{return s;}let mut end=max;while !s.is_char_boundary(end){end-=1;}&s[..end]}
/// `targets` reply from `session_tabs` data: only live views whose target is known, never another Workroom's. `tab` is the
/// native tab name (`main`, `t…`, `ai<n>`), so the sidecar finds the AI tab it opened by name, never by a list diff.
pub(crate) fn targets(req:u32,tabs:&Value)->Vec<u8>{
 let list:Vec<Value>=tabs.as_array().map(|tabs|tabs.iter().filter(|t|t["closed"]!=true&&t["closing"]!=true).filter_map(|t|{
  let id=t["targetId"].as_str().filter(|s|token(s))?;
  let tab=t["tab"].as_str().filter(|n|super::safe_tab(n)).unwrap_or("main");
  Some(json!({"targetId":id,"type":"page","url":clip(t["url"].as_str().unwrap_or(""),MAX_URL),"title":t["title"].as_str().unwrap_or(""),"tab":tab}))
 }).take(MAX_TARGETS).collect()).unwrap_or_default();
 frame(json!({"v":1,"t":"targets","req":req,"targets":list}))
}

// ---- Router ------------------------------------------------------------------------------------------------------

/// `Msg` is one channel's `msg` frame: it counts toward that channel's share of the write queue. `Frame` is control.
#[derive(Debug,PartialEq)]
pub(crate) enum Out{Frame(Vec<u8>),Msg{ch:u32,frame:Vec<u8>},Detach{view:String,session:String}}
#[derive(Debug,PartialEq)]
/// `Download`: answered by the native browser itself, never sent to CEF as a DevTools message.
pub(crate) enum Plan{Drop,Reply(Vec<u8>),Dispatch{view:String,id:i32,bytes:Vec<u8>},Download{view:String,id:u32,url:String,path:String}}
/// `anchor`: the lent tab a lease's own channel was opened for (None: an old/frame-model channel).
struct Channel{view:String,root:String,pending:HashSet<i32>,anchor:Option<String>}
struct Attach{req:u32,view:String,deadline:Instant,orphan:bool,anchor:Option<String>}
/// Channel table. `sessions` maps every session a channel may address (its root S plus descendants CDP announced
/// under it) to (channel, parent). `natives` maps a rewritten native id to (channel, the sidecar's original id).
pub(crate) struct Router{channels:BTreeMap<u32,Channel>,sessions:HashMap<String,(u32,Option<String>)>,natives:HashMap<i32,(u32,u32)>,attaches:BTreeMap<i32,Attach>,protected:HashSet<String>,detaches:HashMap<i32,String>,detach_failed:HashSet<String>,next_native:i32,next_channel:u32}
impl Default for Router{fn default()->Self{Router{channels:BTreeMap::new(),sessions:HashMap::new(),natives:HashMap::new(),attaches:BTreeMap::new(),protected:HashSet::new(),detaches:HashMap::new(),detach_failed:HashSet::new(),next_native:FIRST_NATIVE_ID,next_channel:1}}}
impl Router{
 /// Ids 1 and 2 stay internal (target discovery): native ids run 1_000_000..i32::MAX-1 and wrap, skipping live ones.
 pub(crate) fn next_id(&mut self)->i32{loop{let id=self.next_native;self.next_native=if id>=i32::MAX-1{FIRST_NATIVE_ID}else{id+1};if !self.natives.contains_key(&id)&&!self.attaches.contains_key(&id)&&!self.detaches.contains_key(&id){return id;}}}
 fn next_channel_id(&mut self)->u32{loop{let ch=self.next_channel;self.next_channel=if u64::from(ch)>=MAX_INT{1}else{ch+1};if !self.channels.contains_key(&ch){return ch;}}}
 fn owner(&self,session:&str)->Option<u32>{self.sessions.get(session).map(|(ch,_)|*ch)}
 fn involves(&self,view:&str)->bool{self.channels.values().any(|c|c.view==view)||self.attaches.values().any(|a|a.view==view)}
 /// Pending (not yet timed-out) attaches count toward both limits so concurrent requests cannot overshoot.
 #[cfg(test)] pub(crate) fn begin_attach(&mut self,req:u32,view:&str,now:Instant)->Result<i32,&'static str>{self.begin_attach_for(req,view,None,now)}
 pub(crate) fn begin_attach_for(&mut self,req:u32,view:&str,anchor:Option<&str>,now:Instant)->Result<i32,&'static str>{
  if self.protected.contains(view){return Err("credential-protected");}
  let live=self.attaches.values().filter(|a|!a.orphan);
  let (view_live,total)=live.fold((0usize,0usize),|(v,t),a|(v+usize::from(a.view==view),t+1));
  if self.channels.values().filter(|c|c.view==view).count()+view_live>=CHANNELS_PER_VIEW||self.channels.len()+total>=CHANNELS_TOTAL{return Err("channel-limit");}
  let id=self.next_id();self.attaches.insert(id,Attach{req,view:view.into(),deadline:now+ATTACH_DEADLINE,orphan:false,anchor:anchor.map(str::to_string)});Ok(id)
 }
 /// Quarantine a view before a native secret is obtained. Pending attaches remain tracked so a late success is detached.
 fn protect(&mut self,view:&str)->Vec<Out>{
  self.protected.insert(view.to_string());
  let channels:Vec<u32>=self.channels.iter().filter(|(_,c)|c.view==view).map(|(id,_)|*id).collect();
  let mut out:Vec<Out>=channels.into_iter().flat_map(|id|self.close(id,Some("credential-protected"),true)).collect();
  for attach in self.attaches.values_mut().filter(|a|a.view==view&&!a.orphan){attach.orphan=true;out.push(Out::Frame(refused(attach.req,"credential-protected")));}
  out
 }
 fn track_detach(&mut self,id:i32,view:&str){
  if self.detaches.len()>=MAX_TRACKED_DETACHES{self.detach_failed.insert(view.to_string());}
  else{self.detaches.insert(id,view.to_string());}
 }
 fn fail_detach(&mut self,id:i32,view:&str){self.detaches.remove(&id);self.detach_failed.insert(view.to_string());}
 fn unprotect(&mut self,view:&str){self.protected.remove(view);self.detach_failed.remove(view);}
 fn protected_ready(&self,view:&str)->bool{
  self.protected.contains(view)&&!self.involves(view)&&!self.detaches.values().any(|v|v==view)&&!self.detach_failed.contains(view)
 }
 fn forget_view(&mut self,view:&str){self.protected.remove(view);self.detach_failed.remove(view);self.detaches.retain(|_,v|v!=view);}
 /// CEF refused to dispatch the self-attach.
 pub(crate) fn attach_not_sent(&mut self,id:i32)->Vec<Out>{match self.attaches.remove(&id){Some(a) if !a.orphan=>vec![Out::Frame(refused(a.req,"native-attach-refused"))],_=>vec![]}}
 pub(crate) fn expire(&mut self,now:Instant)->Vec<Out>{
  let mut out=vec![];
  for a in self.attaches.values_mut().filter(|a|!a.orphan&&a.deadline<=now){a.orphan=true;out.push(Out::Frame(refused(a.req,"timeout")));}
  let mut orphans:Vec<(Instant,i32)>=self.attaches.iter().filter(|(_,a)|a.orphan).map(|(id,a)|(a.deadline,*id)).collect();
  if orphans.len()>ORPHANS{orphans.sort();for (_,id) in &orphans[..orphans.len()-ORPHANS]{if let Some(a)=self.attaches.remove(id){if self.protected.contains(&a.view){self.detach_failed.insert(a.view);}}}}
  out
 }
 fn complete(&mut self,attach:Attach,message:&Map<String,Value>)->Vec<Out>{
  let session=message.get("result").and_then(|r|r.get("sessionId")).and_then(Value::as_str);
  let usable=session.filter(|s|token(s)&&!self.sessions.contains_key(*s));
  let mut out=vec![];
  match (attach.orphan,usable){
   (false,Some(s))=>{let ch=self.next_channel_id();self.channels.insert(ch,Channel{view:attach.view,root:s.into(),pending:HashSet::new(),anchor:attach.anchor});self.sessions.insert(s.into(),(ch,None));return vec![Out::Frame(attached(attach.req,ch,s))];},
   (false,None)=>out.push(Out::Frame(refused(attach.req,"native-attach-refused"))),
   (true,_)=>{},
  }
  // A late, duplicate or malformed session still exists in CDP: destroy it rather than leave it attached.
  if let Some(s)=session.filter(|s|token(s)&&self.owner(s).is_none()){out.push(Out::Detach{view:attach.view,session:s.into()});}
  out
 }
 fn close(&mut self,ch:u32,reason:Option<&str>,detach:bool)->Vec<Out>{
  let Some(c)=self.channels.remove(&ch) else{return vec![]};
  self.sessions.retain(|_,(owner,_)|*owner!=ch);for id in &c.pending{self.natives.remove(id);}
  let mut out=vec![];if let Some(r)=reason{out.push(Out::Frame(closed(ch,r)));}if detach{out.push(Out::Detach{view:c.view,session:c.root});}out
 }
 /// Removes a descendant session and everything CDP attached beneath it.
 fn forget(&mut self,session:&str){
  let mut gone:HashSet<String>=HashSet::from([session.to_string()]);
  loop{let more:Vec<String>=self.sessions.iter().filter(|(s,(_,p))|!gone.contains(*s)&&p.as_ref().is_some_and(|p|gone.contains(p))).map(|(s,_)|s.clone()).collect();if more.is_empty(){break;}gone.extend(more);}
  self.sessions.retain(|s,_|!gone.contains(s));
 }
 /// One CEF observer message. Returns 1 when CEF must not handle it itself: a bridged or attach reply (never also a
 /// method result), and any message of a flattened child session. CEF cannot parse a child session's envelope and logs
 /// the message's first bytes (page origins, URLs, console values) as a warning, while none of its own handling uses
 /// them. Root messages return 0 so the internal id-1 target discovery keeps working.
 pub(crate) fn observe(&mut self,view:&str,raw:&[u8])->(i32,Vec<Out>){let (handled,out)=self.route(view,raw);(if handled==0&&child_message(raw){1}else{handled},out)}
 fn route(&mut self,view:&str,raw:&[u8])->(i32,Vec<Out>){
  if !self.involves(view)&&!self.detaches.values().any(|v|v==view){return (0,vec![]);}
  if raw.len()>MAX_FRAME&&!raw.starts_with(br#"{"id":"#){
   // Too large to forward: only an event of one of this view's sessions closes its channel.
   return (0,self.oversized_event(view,raw));
  }
  let Ok(Value::Object(message))=serde_json::from_slice::<Value>(&tolerant(raw)) else{return self.undecodable(view,raw)};
  if let Some(id)=message.get("id"){
   let Some(id)=id.as_i64().and_then(|n|i32::try_from(n).ok()) else{return (0,vec![])};
   if self.detaches.get(&id).is_some_and(|v|v==view){self.detaches.remove(&id);if message.contains_key("error"){self.detach_failed.insert(view.to_string());}return (1,vec![]);}
   if let Some(&(ch,orig))=self.natives.get(&id).filter(|(ch,_)|self.channels.get(ch).is_some_and(|c|c.view==view)){
    self.natives.remove(&id);if let Some(c)=self.channels.get_mut(&ch){c.pending.remove(&id);}
    let frame=reply_msg(ch,orig,id,raw,message);
    return (1,if frame.len()>MAX_FRAME{self.close(ch,Some("limit"),true)}else{vec![Out::Msg{ch,frame}]});
   }
   if self.attaches.get(&id).is_some_and(|a|a.view==view){let attach=self.attaches.remove(&id).unwrap();return (1,self.complete(attach,&message));}
   return (0,vec![]);
  }
  let Some(method)=message.get("method").and_then(Value::as_str) else{return (0,vec![])};
  let child=message.get("params").and_then(|p|p.get("sessionId")).and_then(Value::as_str);
  let Some(envelope)=message.get("sessionId").and_then(Value::as_str) else{
   // CDP announces the end of a channel's own session S as a ROOT event.
   if method=="Target.detachedFromTarget"{if let Some(ch)=child.and_then(|s|self.sessions.get(s)).filter(|(_,p)|p.is_none()).map(|(ch,_)|*ch).filter(|ch|self.channels[ch].view==view){
    let mut out=vec![];let frame=raw_msg(ch,raw);if frame.len()<=MAX_FRAME{out.push(Out::Msg{ch,frame});}
    out.extend(self.close(ch,Some("target-closed"),false));return (0,out);
   }}
   return (0,vec![]);
  };
  let Some(ch)=self.owner(envelope).filter(|ch|self.channels[ch].view==view) else{return (0,vec![])};
  let frame=raw_msg(ch,raw);if frame.len()>MAX_FRAME{return (0,self.close(ch,Some("limit"),true));}
  let mut out=vec![Out::Msg{ch,frame}];
  match (method,child){
   ("Target.attachedToTarget",Some(child)) if token(child)&&!self.sessions.contains_key(child)=>{
    if self.sessions.values().filter(|(c,_)|*c==ch).count()>=SESSIONS_PER_CHANNEL{out.extend(self.close(ch,Some("limit"),true));}
    else{self.sessions.insert(child.into(),(ch,Some(envelope.into())));}
   },
   ("Target.detachedFromTarget",Some(child)) if self.sessions.get(child).is_some_and(|(c,p)|*c==ch&&p.is_some())=>self.forget(child),
   _=>{},
  }
  (0,out)
 }
 fn oversized_event(&mut self,view:&str,raw:&[u8])->Vec<Out>{
  let Ok(Value::Object(message))=serde_json::from_slice::<Value>(&tolerant(raw)) else{return vec![]};
  match message.get("sessionId").and_then(Value::as_str).and_then(|s|self.owner(s)).filter(|ch|self.channels[ch].view==view){Some(ch)=>self.close(ch,Some("limit"),true),None=>vec![]}
 }
 /// A reply that cannot be decoded even with lone surrogates tolerated (e.g. invalid UTF-8) still ends its command, so
 /// the sidecar sees an error instead of a silent timeout. Chrome writes the reply id first.
 fn undecodable(&mut self,view:&str,raw:&[u8])->(i32,Vec<Out>){
  let Some(rest)=raw.strip_prefix(br#"{"id":"#) else{return (0,vec![])};
  let digits=rest.iter().take_while(|b|b.is_ascii_digit()).count();
  let Some(id)=std::str::from_utf8(&rest[..digits]).ok().and_then(|d|d.parse::<i32>().ok()) else{return (0,vec![])};
  let Some(&(ch,orig))=self.natives.get(&id).filter(|(ch,_)|self.channels.get(ch).is_some_and(|c|c.view==view)) else{return (0,vec![])};
  self.natives.remove(&id);if let Some(c)=self.channels.get_mut(&ch){c.pending.remove(&id);}
  (1,vec![Out::Msg{ch,frame:error(ch,orig,-32003,"Native browser reply could not be decoded.")}])
 }
 /// Validated `send`, for a view that holds no alert for the AI, in a Workroom without a lent tab (see `send_gated`).
 #[cfg(test)] pub(crate) fn send(&mut self,ch:u32,command:Map<String,Value>)->Plan{self.send_with(ch,command,&|_|false,&|_|false)}
 /// `send_gated` in a Workroom without a lent tab (the frame model and the helpdesk).
 #[cfg(test)] pub(crate) fn send_with(&mut self,ch:u32,command:Map<String,Value>,ai_alert:&dyn Fn(&str)->bool,ai_holds:&dyn Fn(&str)->bool)->Plan{self.send_gated(ch,command,ai_alert,ai_holds,&|_|false)}
 /// Validated `send`. Nothing outside the allowlist, the channel's own sessions or its pending budget reaches CEF.
 /// `Page.handleJavaScriptDialog` is only an AI's acceptance of the alert the view holds for it (`ai_alert(view)`):
 /// exactly `{accept:true}`, no prompt text, never a confirm, prompt or leave-page dialog (those are the person's).
 /// `Input.dispatchMouseEvent` is only the AI's hover: exactly `{type:"mouseMoved",x,y}` with whole coordinates, so no
 /// button, wheel, drag or click at a screen point can ever travel this link.
 /// The two file commands exist only while the AI holds the view (`ai_holds(view)`, the native lock) and take one exact
 /// shape: `DOM.setFileInputFiles` is one absolute path for one object (the upload the person approved in the bar), and
 /// `AgentsToZ.download` is one HTTP(S) address and one absolute path on the view's own page session, answered natively.
 /// 「탭 빌려주기」: in a Workroom with a lent tab (`session_has_lease(view)`) or on a lease's own channel, `Input.*` reaches
 /// only a view the AI holds; a lease channel also navigates, uploads and downloads only there (tab_ownership).
 pub(crate) fn send_gated(&mut self,ch:u32,mut command:Map<String,Value>,ai_alert:&dyn Fn(&str)->bool,ai_holds:&dyn Fn(&str)->bool,session_has_lease:&dyn Fn(&str)->bool)->Plan{
  let Some(channel)=self.channels.get(&ch) else{return Plan::Drop};
  let (root,busy,view,anchored)=(channel.root.clone(),channel.pending.len()>=PENDING_PER_CHANNEL,channel.view.clone(),channel.anchor.is_some());
  let orig=int(command.get("id")).unwrap_or(0);
  let reply=|code:i32,text:&str|Plan::Reply(error(ch,orig,code,text));
  let method=command.get("method").and_then(Value::as_str).unwrap_or("");
  if !ALLOWED.contains(&method){return reply(-32601,NOT_ALLOWED);}
  if self.owner(command.get("sessionId").and_then(Value::as_str).unwrap_or(""))!=Some(ch){return reply(-32001,NOT_MINE);}
  if (method.starts_with("Input.")||anchored)&&!super::tab_ownership::command_allowed(method,ai_holds(&view),session_has_lease(&view),anchored){return reply(-32601,NOT_ALLOWED);}
  if method=="Page.handleJavaScriptDialog"{
   let shape=command.get("params").and_then(Value::as_object).is_some_and(|p|p.len()==1&&p.get("accept")==Some(&Value::Bool(true)));
   if !shape||!ai_alert(&view){return reply(-32601,NOT_ALLOWED);}
  }
  if method=="Input.dispatchMouseEvent"{
   let whole=|v:Option<&Value>|v.and_then(Value::as_u64).is_some_and(|n|n<=100_000);
   let shape=command.get("params").and_then(Value::as_object).is_some_and(|p|p.len()==3&&p.get("type").and_then(Value::as_str)==Some("mouseMoved")&&whole(p.get("x"))&&whole(p.get("y")));
   if !shape{return reply(-32601,NOT_ALLOWED);}
  }
  if method=="DOM.setFileInputFiles"{
   let shape=command.get("params").and_then(Value::as_object).is_some_and(|p|p.len()==2&&p.get("objectId").is_some_and(Value::is_string)
    &&p.get("files").and_then(Value::as_array).is_some_and(|f|f.len()==1&&f[0].as_str().is_some_and(plain_path)));
   if !shape||!ai_holds(&view){return reply(-32601,NOT_ALLOWED);}
  }
  if method==DOWNLOAD{
   let params=command.get("params").and_then(Value::as_object).filter(|p|p.len()==2);
   let url=params.and_then(|p|p.get("url")).and_then(Value::as_str).filter(|u|u.len()<=MAX_URL&&(u.starts_with("https://")||u.starts_with("http://")));
   let path=params.and_then(|p|p.get("path")).and_then(Value::as_str).filter(|p|plain_path(p));
   let (Some(url),Some(path))=(url,path) else{return reply(-32601,NOT_ALLOWED)};
   if command.get("sessionId").and_then(Value::as_str)!=Some(root.as_str())||!ai_holds(&view){return reply(-32601,NOT_ALLOWED);}
   return Plan::Download{view,id:orig,url:url.to_string(),path:path.to_string()};
  }
  if method=="Target.detachFromTarget"{
   // Only a descendant; S itself ends through `detach`, and no other key may name a target.
   let params=command.get("params").and_then(Value::as_object).filter(|p|p.len()==1);
   match params.and_then(|p|p.get("sessionId")).and_then(Value::as_str){
    Some(s) if s==root=>return reply(-32601,NOT_ALLOWED),
    Some(s) if self.owner(s)==Some(ch)=>{},
    Some(_)=>return reply(-32001,NOT_MINE),
    None=>return reply(-32601,NOT_ALLOWED),
   }
  }
  if busy{return reply(-32000,"Native browser queue full.");}
  let id=self.next_id();command.insert("id".into(),json!(id));
  let bytes=serde_json::to_vec(&Value::Object(command)).unwrap_or_default();
  self.natives.insert(id,(ch,orig));if let Some(c)=self.channels.get_mut(&ch){c.pending.insert(id);}
  Plan::Dispatch{view,id,bytes}
 }
 /// CEF returned 0 from SendDevToolsMessage, or the view is gone.
 /// A host-only notice on `view`'s own top-level page sessions (never a child iframe session, never another view's
 /// channel). CDP reports nothing for what the native handlers refuse while the AI holds the page: CEF's `can_download`
 /// returns 0 before any download item exists, so `Page.downloadWillBegin` never fires (measured, F13 coverage run).
 /// Only `AgentsToZ.*` names are sent; pages cannot reach this path.
 pub(crate) fn notice(&self,view:&str,method:&str,params:&Value)->Vec<Out>{
  if !method.starts_with("AgentsToZ."){return vec![];}
  let mut sessions:Vec<(&String,u32)>=self.sessions.iter().filter(|(_,(ch,parent))|parent.is_none()&&self.channels.get(ch).is_some_and(|c|c.view==view)).map(|(s,(ch,_))|(s,*ch)).collect();sessions.sort();
  sessions.into_iter().filter_map(|(session,ch)|{let raw=json!({"method":method,"params":params,"sessionId":session}).to_string();let frame=raw_msg(ch,raw.as_bytes());(frame.len()<=MAX_FRAME).then_some(Out::Msg{ch,frame})}).collect()
 }
 pub(crate) fn not_accepted(&mut self,id:i32)->Vec<Out>{
  let Some((ch,orig))=self.natives.remove(&id) else{return vec![]};if let Some(c)=self.channels.get_mut(&ch){c.pending.remove(&id);}
  vec![Out::Msg{ch,frame:error(ch,orig,-32002,"Native browser did not accept the command.")}]
 }
 pub(crate) fn detach(&mut self,ch:u32)->Vec<Out>{self.close(ch,Some("detached"),true)}
 /// The view closed (`target-closed`) or its DevTools agent detached (`agent-detached`): its sessions are already gone.
 pub(crate) fn view_gone(&mut self,view:&str,reason:&str)->Vec<Out>{
  let chs:Vec<u32>=self.channels.iter().filter(|(_,c)|c.view==view).map(|(ch,_)|*ch).collect();
  let mut out:Vec<Out>=chs.into_iter().flat_map(|ch|self.close(ch,Some(reason),false)).collect();
  let ids:Vec<i32>=self.attaches.iter().filter(|(_,a)|a.view==view).map(|(id,_)|*id).collect();
  for id in ids{if let Some(a)=self.attaches.remove(&id).filter(|a|!a.orphan){out.push(Out::Frame(refused(a.req,if reason=="target-closed"{"view-closed"}else{"native-attach-refused"})));}}
  out
 }
 /// Link ended or was replaced: every channel goes, each S is destroyed, and in-flight attaches detach on arrival.
 pub(crate) fn drain(&mut self,reason:Option<&str>)->Vec<Out>{
  let chs:Vec<u32>=self.channels.keys().copied().collect();
  for a in self.attaches.values_mut(){a.orphan=true;}
  chs.into_iter().flat_map(|ch|self.close(ch,reason,true)).collect()
 }
}

// ---- Link state (UI thread) --------------------------------------------------------------------------------------

/// One frame in the writer queue. Its slots (the link's and, for a `msg`, its channel's) are released once the writer is
/// done with it or it is dropped unsent.
struct Queued{frame:Vec<u8>,total:Arc<AtomicUsize>,channel:Option<Arc<AtomicUsize>>}
impl Drop for Queued{fn drop(&mut self){self.total.fetch_sub(1,Ordering::Relaxed);if let Some(c)=&self.channel{c.fetch_sub(1,Ordering::Relaxed);}}}
struct Link{generation:u64,tx:SyncSender<Queued>,stream:UnixStream,total:Arc<AtomicUsize>,queued:HashMap<u32,Arc<AtomicUsize>>}
impl Link{
 fn new(generation:u64,tx:SyncSender<Queued>,stream:UnixStream)->Self{Link{generation,tx,stream,total:Arc::default(),queued:HashMap::new()}}
 // Only the UI thread enqueues, so a slot counted here is never overshot by a concurrent producer.
 fn enqueue(&self,frame:Vec<u8>,channel:Option<Arc<AtomicUsize>>)->bool{
  self.total.fetch_add(1,Ordering::Relaxed);if let Some(c)=&channel{c.fetch_add(1,Ordering::Relaxed);}
  self.tx.try_send(Queued{frame,total:self.total.clone(),channel}).is_ok()
 }
}
#[derive(Default)]
struct Bridge{router:Router,link:Option<Link>,deferred:Vec<(String,String)>,posted:bool}
impl Bridge{
 fn apply(&mut self,out:Vec<Out>){for o in out{match o{Out::Frame(f)=>self.emit(f),Out::Msg{ch,frame}=>self.emit_msg(ch,frame),Out::Detach{view,session}=>self.deferred.push((view,session))}}}
 /// Control frames. Never block the UI thread or drop a frame mid-stream: once even the reserve kept for them is full the
 /// peer has stopped reading altogether, and a full queue or dead writer ends the link.
 fn emit(&mut self,frame:Vec<u8>){
  if !(2..=MAX_FRAME).contains(&frame.len()){return;}
  if self.link.as_ref().is_some_and(|l|!l.enqueue(frame,None)){self.fail();}
 }
 fn emit_msg(&mut self,ch:u32,frame:Vec<u8>){
  if !(2..=MAX_FRAME).contains(&frame.len()){return;}
  let Some(link)=self.link.as_mut() else{return};
  if link.queued.len()>CHANNELS_TOTAL*2{let live=&self.router.channels;link.queued.retain(|c,n|live.contains_key(c)||n.load(Ordering::Relaxed)>0);}
  let mine=link.queued.entry(ch).or_default().clone();
  // Event volume is one channel's problem: past its share, or into the control reserve, only it ends (`limit`, S
  // destroyed). Never the shared link, which every Workroom and the person's own browser use.
  if mine.load(Ordering::Relaxed)>=CHANNEL_QUEUE||link.total.load(Ordering::Relaxed)>=WRITE_QUEUE-CONTROL_RESERVE{let out=self.router.close(ch,Some("limit"),true);self.apply(out);return;}
  if !link.enqueue(frame,Some(mine)){self.fail();}
 }
 fn fail(&mut self){if let Some(link)=self.link.take(){let _=link.stream.shutdown(Shutdown::Both);let out=self.router.drain(None);self.apply(out);}}
 fn stop(&mut self){
  self.fail();
  // Browser shutdown destroys the remaining sessions. Do not send late detaches into CEF.
  self.deferred.clear();
  self.posted=false;
 }
 /// At most one live link: a restarted sidecar's link replaces the older one after that one's channels are cleaned.
 fn install(&mut self,link:Link){
  if self.link.as_ref().is_some_and(|old|old.generation>link.generation){let _=link.stream.shutdown(Shutdown::Both);return;}
  let out=self.router.drain(Some("replaced"));self.apply(out);
  // Dropping the old sender lets its writer flush those `closed` frames, then shut that socket down.
  self.link=Some(link);
 }
 fn link_closed(&mut self,generation:u64){if self.current(generation){self.fail();}}
 fn current(&self,generation:u64)->bool{self.link.as_ref().is_some_and(|l|l.generation==generation)}
}
thread_local!{static BRIDGE:RefCell<Bridge>=RefCell::new(Bridge::default());}
static GENERATION:AtomicU64=AtomicU64::new(0);
static STOPPED:AtomicBool=AtomicBool::new(false);
/// Short borrow of the bridge. Never call CEF inside `f`: CEF may synchronously re-enter the observer.
fn with<R>(f:impl FnOnce(&mut Bridge)->R)->Option<R>{
 let (result,post)=BRIDGE.with(|cell|{let Ok(mut b)=cell.try_borrow_mut() else{return (None,false)};let r=f(&mut b);let post=!b.deferred.is_empty()&&!b.posted;if post{b.posted=true;}(Some(r),post)});
 if post&&!schedule(false){forget_deferred();}
 result
}
// No engine to run the detaches (not started or shutting down): the sessions die with it.
fn forget_deferred(){BRIDGE.with(|cell|if let Ok(mut b)=cell.try_borrow_mut(){b.deferred.clear();b.posted=false;});}
// Detaching S from inside S's own message dispatch is unsafe, so CDP sends from observer paths run as later UI tasks.
wrap_task!{struct Flush;impl Task{fn execute(&self){flush();}}}
wrap_task!{struct Expire;impl Task{fn execute(&self){with(|b|{let out=b.router.expire(Instant::now());b.apply(out);});}}}
use cef::{rc::Rc as _,wrap_task,ImplBrowser,ImplBrowserHost,ImplTask,Task,WrapTask};
fn schedule(expire:bool)->bool{
 if STOPPED.load(Ordering::SeqCst)||!super::READY.load(Ordering::SeqCst){return false;}
 if expire{let mut task=Expire::new();cef::post_delayed_task(cef::ThreadId::UI,Some(&mut task),ATTACH_DEADLINE.as_millis() as i64+50)!=0}
 else{let mut task=Flush::new();cef::post_task(cef::ThreadId::UI,Some(&mut task))!=0}
}
fn host_of(view:&str)->Option<cef::BrowserHost>{super::RUNTIME.with(|r|r.try_borrow().ok()?.as_ref()?.views.get(view)?.browser.host())}
fn flush(){
 let work=with(|b|{b.posted=false;std::mem::take(&mut b.deferred)}).unwrap_or_default();
 for (view,session) in work{
  let Some(id)=with(|b|{let id=b.router.next_id();b.router.track_detach(id,&view);id}) else{continue};
  let Some(host)=host_of(&view) else{with(|b|b.router.fail_detach(id,&view));continue};
  // A protected view is usable for secrets only after CEF acknowledges every old session's detach.
  let detach=json!({"id":id,"method":"Target.detachFromTarget","params":{"sessionId":session}}).to_string();
  if host.send_dev_tools_message(Some(detach.as_bytes()))==0{with(|b|b.router.fail_detach(id,&view));}
 }
}
/// Observer entry point (UI thread). Touches only the bridge, never RUNTIME (it may be borrowed by the caller).
pub(crate) fn observe(view:&str,raw:&[u8])->i32{with(|b|{let (handled,out)=b.router.observe(view,raw);b.apply(out);handled}).unwrap_or(0)}
/// CEF: pending results are lost and subscriptions cancelled.
pub(crate) fn agent_detached(view:&str){with(|b|{if b.router.protected.contains(view)&&b.router.involves(view){b.router.detach_failed.insert(view.to_string());}let out=b.router.view_gone(view,"agent-detached");b.apply(out);});}
/// UI thread, from a native handler. Never call it while holding a view's `shared` lock across CEF calls.
pub(crate) fn notify(view:&str,method:&str,params:Value){with(|b|{let out=b.router.notice(view,method,&params);b.apply(out);});}
pub(crate) fn view_closed(view:&str){with(|b|{let out=b.router.view_gone(view,"target-closed");b.apply(out);b.router.forget_view(view);});}
/// Starts revocation and blocks new sidecar attaches. This is not sufficient on its own: wait for `protection_ready`.
pub(crate) fn protect(view:&str){with(|b|{let out=b.router.protect(view);b.apply(out);});}
/// A protected view may be attached again (a Workroom sign-in whose password fields are empty again). Old detaches stay tracked.
pub(crate) fn unprotect(view:&str){with(|b|b.router.unprotect(view));}
/// Fail closed until all earlier attached sessions are detached and every native detach has been acknowledged.
pub(crate) fn protection_ready(view:&str)->bool{with(|b|b.router.protected_ready(view)&&!b.deferred.iter().any(|(v,_)|v==view)).unwrap_or(false)}
/// An AI DevTools session is attached to (or attaching to) this view: it must keep its page.
pub(crate) fn in_use(view:&str)->bool{with(|b|b.router.involves(view)).unwrap_or(true)}
/// Engine teardown on the UI thread: wake the reader and writer and refuse any posts already queued.
pub(crate) fn stop(){
 STOPPED.store(true,Ordering::SeqCst);
 with(Bridge::stop);
}
fn emit(frame:Vec<u8>){with(|b|b.emit(frame));}
fn inbound(generation:u64,frame:Inbound){
 if STOPPED.load(Ordering::SeqCst){return;}
 if with(|b|b.current(generation))!=Some(true){return;}
 match frame{
  Inbound::Attach{req,workroom,target,anchor}=>attach(req,&workroom,&target,anchor.as_deref()),
  Inbound::List{req,workroom}=>list(req,&workroom),
  Inbound::Send{ch,msg}=>send(ch,msg),
  Inbound::Detach{ch}=>{with(|b|{let out=b.router.detach(ch);b.apply(out);});},
  Inbound::Open{req,workroom,anchor}=>agent_tab_open(req,&workroom,anchor.as_deref()),
  Inbound::Close{req,workroom,target,anchor}=>agent_tab_close(req,&workroom,&target,anchor.as_deref()),
 }
}
/// Never inside `with`: creating or closing a browser may re-enter the DevTools observer.
fn agent_tab_open(req:u32,workroom:&str,anchor:Option<&str>){
 if !(token(workroom)&&super::safe_id(workroom)&&anchor.is_none_or(token)){return emit(refused(req,"invalid-request"));}
 emit(match super::agent_open(workroom,anchor){Ok(tab)=>tab_reply(req,&tab),Err(code)=>refused(req,code)});
}
fn agent_tab_close(req:u32,workroom:&str,target:&str,anchor:Option<&str>){
 if !(token(workroom)&&super::safe_id(workroom)&&token(target)&&anchor.is_none_or(token)){return emit(refused(req,"invalid-request"));}
 emit(match super::agent_close(workroom,target,anchor){Ok(tab)=>tab_reply(req,&tab),Err(code)=>refused(req,code)});
}
fn list(req:u32,workroom:&str){
 if token(workroom)&&super::safe_id(workroom){super::probe_targets(workroom);}
 let reply=if !(token(workroom)&&super::safe_id(workroom)){refused(req,"invalid-request")}else{super::RUNTIME.with(|r|{
  let Ok(slot)=r.try_borrow() else{return refused(req,"engine-unavailable")};let Some(runtime)=slot.as_ref() else{return refused(req,"engine-unavailable")};
  targets(req,&super::session_tabs(runtime,workroom))
 })};
 emit(reply);
}
fn attach(req:u32,workroom:&str,target:&str,anchor:Option<&str>){
 if !(token(workroom)&&super::safe_id(workroom)&&token(target)&&anchor.is_none_or(token)){return emit(refused(req,"invalid-request"));}
 // Only this Workroom's live view whose discovered target is exactly `target`.
 let found=super::RUNTIME.with(|r|{
  let Ok(slot)=r.try_borrow() else{return Err("engine-unavailable")};let Some(runtime)=slot.as_ref() else{return Err("engine-unavailable")};
  let mut closing=false;
  for (key,view) in &runtime.views{
   if view.session!=workroom{continue;}
   let (gone,mine)={let s=view.shared.lock().unwrap();if s.target.as_deref()!=Some(target){continue;}(s.closed||s.closing,super::tab_ownership::channel_may_attach(anchor,s.lease_anchor.as_deref()))};
   if gone{closing=true;continue;}
   // A lease's own link reaches only that lease's tabs (M10).
   if !mine{return Err("not-held");}
   return view.browser.host().map(|host|(key.clone(),host)).ok_or("view-closed");
  }
  Err(if closing{"view-closed"}else{"view-not-found"})
 });
 let (view,host)=match found{Ok(found)=>found,Err(code)=>return emit(refused(req,code))};
 let id=match with(|b|b.router.begin_attach_for(req,&view,anchor,Instant::now())){Some(Ok(id))=>id,Some(Err(code))=>return emit(refused(req,code)),None=>return};
 let message=json!({"id":id,"method":"Target.attachToTarget","params":{"targetId":target,"flatten":true}}).to_string();
 // The reply may arrive synchronously inside this call; the attach entry already exists.
 if host.send_dev_tools_message(Some(message.as_bytes()))==0{with(|b|{let out=b.router.attach_not_sent(id);b.apply(out);});return;}
 schedule(true);
}
/// Whether `view` holds an alert for the AI now (lib.rs `Dialogs`): the only dialog an AI may answer.
fn ai_alert(view:&str)->bool{super::RUNTIME.with(|r|r.try_borrow().ok().and_then(|r|r.as_ref().and_then(|rt|rt.views.get(view).map(|v|v.shared.lock().is_ok_and(|s|s.ai_alert.is_some())))).unwrap_or(false))}
/// Whether the AI holds `view` now (the native lock): the only time a file command may reach it.
fn ai_holds(view:&str)->bool{super::RUNTIME.with(|r|r.try_borrow().ok().and_then(|r|r.as_ref().and_then(|rt|rt.views.get(view).map(|v|v.shared.lock().is_ok_and(|s|!s.human&&!s.closed&&!s.closing&&!s.secret_protected)))).unwrap_or(false))}
/// Whether `view`'s Workroom has a lent tab now (a live `lease_locked` view): then input reaches only AI-held views.
fn session_has_lease(view:&str)->bool{super::RUNTIME.with(|r|r.try_borrow().ok().and_then(|r|r.as_ref().and_then(|rt|{let session=rt.views.get(view)?.session.clone();Some(rt.views.values().any(|v|v.session==session&&v.shared.lock().is_ok_and(|s|s.lease_locked&&!s.closed&&!s.closing)))})).unwrap_or(true))}
fn send(ch:u32,command:Map<String,Value>){
 match with(|b|b.router.send_gated(ch,command,&ai_alert,&ai_holds,&session_has_lease)){
  Some(Plan::Reply(frame))=>{with(|b|b.emit_msg(ch,frame));},
  Some(Plan::Download{view,id,url,path})=>{
   let frame=match super::approved_download(&view,&url,&path){Ok(())=>msg(ch,json!({"id":id,"result":{}})),Err(text)=>error(ch,id,-32000,text)};
   with(|b|b.emit_msg(ch,frame));
  },
  Some(Plan::Dispatch{view,id,bytes})=>{
   // The pending entry exists before CEF can reply synchronously.
   let accepted=host_of(&view).is_some_and(|host|host.send_dev_tools_message(Some(&bytes))!=0);
   if !accepted{with(|b|{let out=b.router.not_accepted(id);b.apply(out);});}
  },
  _=>{},
 }
}

// ---- Link I/O ----------------------------------------------------------------------------------------------------

#[derive(Default)]
struct Gate{count:Mutex<usize>,space:Condvar}
// Released when the posted frame ran or was dropped unrun (an event loop that already exited).
struct Ticket(Arc<Gate>);
impl Drop for Ticket{fn drop(&mut self){if let Ok(mut n)=self.0.count.lock(){*n=n.saturating_sub(1);}self.0.space.notify_one();}}
impl Gate{fn enter(self:&Arc<Self>)->Ticket{let mut n=self.count.lock().unwrap();while *n>=IN_FLIGHT{n=self.space.wait(n).unwrap();}*n+=1;Ticket(self.clone())}}
fn read_frame(stream:&mut UnixStream)->std::io::Result<Vec<u8>>{
 let mut length=[0u8;4];
 stream.set_read_timeout(None)?;stream.read_exact(&mut length[..1])?;
 // A started frame must finish: a stalled peer cannot hold a half-read frame forever.
 stream.set_read_timeout(Some(Duration::from_secs(10)))?;stream.read_exact(&mut length[1..])?;
 let size=u32::from_be_bytes(length) as usize;
 if !(2..=MAX_FRAME).contains(&size){return Err(std::io::ErrorKind::InvalidData.into());}
 let mut body=vec![0;size];stream.read_exact(&mut body)?;Ok(body)
}
/// Serves one private link. A reader thread decodes frames and posts each, in order, to the CEF UI thread through
/// `post`; one writer thread owns the write half behind a bounded queue, of which each channel may fill only its share.
/// EOF, a violation, a full control reserve or a failed write shuts the socket down and drops every channel (each S is
/// detached). A newer link replaces an older one.
pub fn serve_link(stream:UnixStream,post:Arc<dyn Fn(Box<dyn FnOnce()+Send>)+Send+Sync>){
 if STOPPED.load(Ordering::SeqCst){return;}
 let generation=GENERATION.fetch_add(1,Ordering::SeqCst)+1;
 let (Ok(mut reader),Ok(mut writer))=(stream.try_clone(),stream.try_clone()) else{let _=stream.shutdown(Shutdown::Both);return;};
 let (tx,rx)=mpsc::sync_channel::<Queued>(WRITE_QUEUE);
 // No write deadline: a sidecar whose JS thread is busy only costs the channels that outgrow their queue share, while a
 // dead peer fails the write (the supervisor replaces the sidecar only after it exited).
 let wrote=std::thread::Builder::new().name("workroom-devtools-writer".into()).spawn(move||{
  for queued in rx{if writer.write_all(&(queued.frame.len() as u32).to_be_bytes()).and_then(|()|writer.write_all(&queued.frame)).is_err(){break;}}
  let _=writer.shutdown(Shutdown::Both);
 });
 if wrote.is_err(){let _=stream.shutdown(Shutdown::Both);return;}
 // Posted before the reader starts, so the UI thread installs this link before its first frame.
 post(Box::new(move||{
  if STOPPED.load(Ordering::SeqCst){
   let _=stream.shutdown(Shutdown::Both);
   return;
  }
  with(|b|b.install(Link::new(generation,tx,stream)));
 }));
 let (gate,reader_post)=(Arc::new(Gate::default()),post.clone());
 let read=std::thread::Builder::new().name("workroom-devtools-reader".into()).spawn(move||{
  while let Some(frame)=read_frame(&mut reader).ok().and_then(|payload|decode(&payload).ok()){
   let ticket=gate.enter();reader_post(Box::new(move||{let _ticket=ticket;inbound(generation,frame);}));
  }
  let _=reader.shutdown(Shutdown::Both);
  reader_post(Box::new(move||{with(|b|b.link_closed(generation));}));
 });
 if read.is_err(){post(Box::new(move||{with(|b|b.link_closed(generation));}));}
}

#[cfg(test)]
mod tests{
 use super::*;
 fn parse(f:&[u8])->Value{serde_json::from_slice(f).unwrap()}
 fn frames(out:&[Out])->Vec<Value>{out.iter().filter_map(|o|match o{Out::Frame(f)=>Some(parse(f)),Out::Msg{ch,frame}=>{let f=parse(frame);assert_eq!(f["ch"],*ch,"a msg counts toward its own channel");Some(f)},_=>None}).collect()}
 fn detaches(out:&[Out])->Vec<(String,String)>{out.iter().filter_map(|o|match o{Out::Detach{view,session}=>Some((view.clone(),session.clone())),_=>None}).collect()}
 fn cmd(id:u32,method:&str,session:&str)->Map<String,Value>{let Value::Object(m)=json!({"id":id,"method":method,"sessionId":session})else{unreachable!()};m}
 // Opens a channel on `view` whose root session is `session`; returns (ch, attach native id).
 fn open(r:&mut Router,view:&str,req:u32,session:&str)->u32{
  let id=r.begin_attach(req,view,Instant::now()).unwrap();
  let (handled,out)=r.observe(view,json!({"id":id,"result":{"sessionId":session}}).to_string().as_bytes());
  assert_eq!(handled,1);let f=frames(&out);assert_eq!(f.len(),1);assert_eq!(f[0]["t"],"attached");assert_eq!(f[0]["req"],req);assert_eq!(f[0]["sessionId"],session);
  f[0]["ch"].as_u64().unwrap() as u32
 }
 // Same, for a lease's own channel (`anchor`: its lent tab's target).
 fn open_for(r:&mut Router,view:&str,req:u32,session:&str,anchor:&str)->u32{
  let id=r.begin_attach_for(req,view,Some(anchor),Instant::now()).unwrap();
  let (_,out)=r.observe(view,json!({"id":id,"result":{"sessionId":session}}).to_string().as_bytes());
  frames(&out)[0]["ch"].as_u64().unwrap() as u32
 }
 fn dispatch(p:Plan)->(String,i32,Value){match p{Plan::Dispatch{view,id,bytes}=>(view,id,parse(&bytes)),other=>panic!("not dispatched: {other:?}")}}
 fn reply(p:Plan)->Value{match p{Plan::Reply(f)=>parse(&f),other=>panic!("not a reply: {other:?}")}}

 #[test] fn credential_protection_revokes_channels_waits_for_detach_and_blocks_reattach(){
  let mut r=Router::default();let a=open(&mut r,"view-a",1,"S1");let b=open(&mut r,"view-b",2,"S2");
  let (_,pending,_)=dispatch(r.send(a,cmd(3,"Runtime.evaluate","S1")));
  let attach=r.begin_attach(4,"view-a",Instant::now()).unwrap();
  let out=r.protect("view-a");assert_eq!(detaches(&out),vec![("view-a".into(),"S1".into())]);
  assert_eq!(r.begin_attach(5,"view-a",Instant::now()),Err("credential-protected"));
  assert!(!r.protected_ready("view-a"));assert!(r.channels.contains_key(&b));
  assert!(frames(&r.observe("view-a",json!({"id":pending,"result":{"result":{"value":"fixture-secret"}},"sessionId":"S1"}).to_string().as_bytes()).1).is_empty());
  r.track_detach(77,"view-a");
  let (_,late)=r.observe("view-a",json!({"id":attach,"result":{"sessionId":"LATE"}}).to_string().as_bytes());
  assert_eq!(detaches(&late),vec![("view-a".into(),"LATE".into())]);r.track_detach(78,"view-a");
  assert!(!r.protected_ready("view-a"));
  assert_eq!(r.observe("view-a",br#"{"id":77,"result":{}}"#).0,1);assert!(!r.protected_ready("view-a"));
  assert_eq!(r.observe("view-a",br#"{"id":78,"result":{}}"#).0,1);assert!(r.protected_ready("view-a"));
  assert!(!r.protected_ready("view-b"));
 }
 #[test] fn a_native_notice_reaches_only_this_views_top_level_sessions(){
  let mut r=Router::default();let a=open(&mut r,"view-a",1,"S1");let b=open(&mut r,"view-b",2,"S2");
  // A child (iframe) session of view-a's channel never gets the notice.
  let (_,_)=r.observe("view-a",json!({"method":"Target.attachedToTarget","params":{"sessionId":"C1","targetInfo":{"type":"iframe"}},"sessionId":"S1"}).to_string().as_bytes());
  let out=r.notice("view-a","AgentsToZ.downloadRefused",&json!({"url":"http://127.0.0.1/report.csv"}));
  let f=frames(&out);assert_eq!(f.len(),1);assert_eq!(f[0]["ch"],a);assert_eq!(f[0]["msg"]["method"],"AgentsToZ.downloadRefused");assert_eq!(f[0]["msg"]["sessionId"],"S1");
  assert_ne!(a,b);assert!(r.notice("view-c","AgentsToZ.downloadRefused",&json!({})).is_empty());
  // Only AgentsToZ.* names: the native side cannot forge a CDP event through it.
  assert!(r.notice("view-a","Page.windowOpen",&json!({"url":"x"})).is_empty());
 }
 #[test] fn a_lifted_sign_in_protection_allows_one_new_attach_and_nothing_else(){
  // Workroom sign-in (2026-12-01): only after the password fields are empty is the view attachable again.
  let mut r=Router::default();r.protect("v");assert_eq!(r.begin_attach(1,"v",Instant::now()),Err("credential-protected"));
  r.track_detach(93,"v");r.fail_detach(93,"v");r.unprotect("v");
  assert!(!r.protected_ready("v"));assert!(r.begin_attach(2,"v",Instant::now()).is_ok());
  assert_eq!(r.begin_attach(3,"w",Instant::now()).map(|_|()),Ok(()));
 }
 #[test] fn credential_protection_fails_closed_on_unknown_detach(){
  let mut r=Router::default();r.protect("v");r.track_detach(91,"v");
  assert!(!r.protected_ready("v"));r.observe("v",br#"{"id":91,"error":{"code":-1}}"#);assert!(!r.protected_ready("v"));
  r.forget_view("v");r.protect("v");r.track_detach(92,"v");r.fail_detach(92,"v");assert!(!r.protected_ready("v"));
 }

 #[test] fn decode_accepts_exactly_the_four_sidecar_frames(){
  assert_eq!(decode(br#"{"v":1,"t":"attach","req":7,"workroom":"session-1234","target":"ABC"}"#),Ok(Inbound::Attach{req:7,workroom:"session-1234".into(),target:"ABC".into(),anchor:None}));
  // A lease's own link (「탭 빌려주기」) names its lent tab: the old shape plus `anchor`, both exact.
  assert_eq!(decode(br#"{"v":1,"t":"attach","req":7,"workroom":"session-1234","target":"ABC","anchor":"T1"}"#),Ok(Inbound::Attach{req:7,workroom:"session-1234".into(),target:"ABC".into(),anchor:Some("T1".into())}));
  assert_eq!(decode(br#"{"v":1,"t":"open","req":8,"workroom":"session-1234","target":"T1"}"#),Ok(Inbound::Open{req:8,workroom:"session-1234".into(),anchor:Some("T1".into())}));
  assert_eq!(decode(br#"{"v":1,"t":"close","req":9,"workroom":"session-1234","target":"T","anchor":"T1"}"#),Ok(Inbound::Close{req:9,workroom:"session-1234".into(),target:"T".into(),anchor:Some("T1".into())}));
  assert_eq!(decode(br#"{"v":1,"t":"list","req":2147483647,"workroom":"w"}"#),Ok(Inbound::List{req:2147483647,workroom:"w".into()}));
  assert_eq!(decode(br#"{"t":"detach","ch":3,"v":1}"#),Ok(Inbound::Detach{ch:3}));
  assert_eq!(decode(br#"{"v":1,"t":"open","req":8,"workroom":"session-1234"}"#),Ok(Inbound::Open{req:8,workroom:"session-1234".into(),anchor:None}));
  assert_eq!(decode(br#"{"v":1,"t":"close","req":9,"workroom":"session-1234","target":"T"}"#),Ok(Inbound::Close{req:9,workroom:"session-1234".into(),target:"T".into(),anchor:None}));
  let Ok(Inbound::Send{ch,msg})=decode(br#"{"v":1,"t":"send","ch":1,"msg":{"id":5,"method":"Page.enable","sessionId":"S","params":{}}}"#)else{panic!()};
  assert_eq!((ch,msg.len()),(1,4));
 }
 #[test] fn tab_replies_carry_exactly_the_tab_name(){
  let f=parse(&tab_reply(3,"ai1"));assert_eq!(f,json!({"v":1,"t":"tab","req":3,"tab":"ai1"}));
  assert!(super::super::agent_tab("w12345678~ai1")&&super::super::agent_tab("w12345678~ai16"));
  for person in ["w12345678","w12345678~main","w12345678~tabc","w12345678~ai","w12345678~aix","w12345678~t1"]{assert!(!super::super::agent_tab(person),"{person}");}
 }
 #[test] fn decode_closes_on_every_structural_violation(){
  for bad in [
   &br#"{"v":2,"t":"list","req":1,"workroom":"w"}"#[..],br#"{"v":"1","t":"list","req":1,"workroom":"w"}"#,br#"{"v":1.0,"t":"list","req":1,"workroom":"w"}"#,
   br#"{"t":"list","req":1,"workroom":"w"}"#,br#"{"v":1,"t":"lists","req":1,"workroom":"w"}"#,br#"{"v":1,"req":1,"workroom":"w"}"#,
   br#"{"v":1,"t":"list","req":1,"workroom":"w","debuggerPort":9222}"#,br#"{"v":1,"t":"list","req":1}"#,br#"{"v":1,"t":"list","req":0,"workroom":"w"}"#,
   br#"{"v":1,"t":"list","req":2147483648,"workroom":"w"}"#,br#"{"v":1,"t":"list","req":-1,"workroom":"w"}"#,br#"{"v":1,"t":"list","req":1.5,"workroom":"w"}"#,
   br#"{"v":1,"t":"list","req":"1","workroom":"w"}"#,br#"{"v":1,"t":"list","req":1,"workroom":7}"#,br#"{"v":1,"t":"attach","req":1,"workroom":"w"}"#,
   br#"{"v":1,"t":"detach","ch":1,"req":1}"#,br#"[1]"#,br#""x""#,br#"{"v":1,"t":"detach","ch":1"#,b"{\"v\":1,\"t\":\"detach\",\"ch\":1,\"x\":\"\xff\"}",b"{",
   br#"{"v":1,"t":"send","ch":1,"msg":{"id":5,"method":"Page.enable"}}"#,br#"{"v":1,"t":"send","ch":1,"msg":{"id":0,"method":"Page.enable","sessionId":"S"}}"#,
   br#"{"v":1,"t":"send","ch":1,"msg":{"id":5,"method":"Page.enable","sessionId":"S","targetId":"T"}}"#,br#"{"v":1,"t":"send","ch":1,"msg":{"id":5,"method":"Page.enable","sessionId":"S","params":[]}}"#,
   br#"{"v":1,"t":"send","ch":1,"msg":{"id":5,"method":7,"sessionId":"S"}}"#,
   br#"{"v":1,"t":"open","req":1,"workroom":"w","url":"https://a.example/"}"#,br#"{"v":1,"t":"open","req":1}"#,br#"{"v":1,"t":"open","req":0,"workroom":"w"}"#,
   br#"{"v":1,"t":"close","req":1,"workroom":"w"}"#,br#"{"v":1,"t":"close","req":1,"workroom":"w","target":"T","tab":"main"}"#,br#"{"v":1,"t":"close","req":1,"workroom":"w","target":7}"#,br#"{"v":1,"t":"send","ch":1,"msg":"{}"}"#,br#"{"v":1,"t":"send","ch":1,"msg":{"id":5,"method":"Page.enable","sessionId":"S"},"extra":1}"#,
   // The lease anchor: a string under its own key only, never a number, null, or another key's name.
   br#"{"v":1,"t":"open","req":1,"workroom":"w","target":7}"#,br#"{"v":1,"t":"open","req":1,"workroom":"w","target":null}"#,br#"{"v":1,"t":"open","req":1,"workroom":"w","anchor":"T1"}"#,
   br#"{"v":1,"t":"open","req":1,"workroom":"w","target":"T1","anchor":"T1"}"#,br#"{"v":1,"t":"attach","req":1,"workroom":"w","target":"T","anchor":7}"#,
   br#"{"v":1,"t":"attach","req":1,"workroom":"w","target":"T","lease":"T1"}"#,br#"{"v":1,"t":"close","req":1,"workroom":"w","target":"T","anchor":false}"#,
   br#"{"v":1,"t":"list","req":1,"workroom":"w","anchor":"T1"}"#,
  ]{assert_eq!(decode(bad),Err(()),"{}",String::from_utf8_lossy(bad));}
  assert_eq!(decode(b"{"),Err(()));assert_eq!(decode(&vec![b' ';MAX_FRAME+1]),Err(()));
 }
 #[test] fn identifier_tokens_follow_the_wire_pattern(){
  for ok in ["a","A.b_c:d-9",&"x".repeat(160)]{assert!(token(ok),"{ok}");}
  for bad in ["","a b","a/b","ä",&"x".repeat(161),"a\n"]{assert!(!token(bad),"{bad}");}
 }
 #[test] fn file_commands_need_the_ai_lock_and_one_exact_shape(){
  let mut r=Router::default();let ch=open(&mut r,"w1",1,"S");
  let with=|method:&str,params:Value|{let mut c=cmd(7,method,"S");c.insert("params".into(),params);c};
  let no=json!({"v":1,"t":"msg","ch":ch,"msg":{"id":7,"error":{"code":-32601,"message":NOT_ALLOWED}}});
  let up=json!({"objectId":"o1","files":["/p/a.txt"]});
  // Without the AI's lock (the person holds the page, or it is protected) no file is ever set.
  assert_eq!(reply(r.send_with(ch,with("DOM.setFileInputFiles",up.clone()),&|_|false,&|_|false)),no);
  for bad in [json!({"files":["/p/a.txt"]}),json!({"objectId":"o1","files":["/p/a","/p/b"]}),json!({"objectId":"o1","files":[]}),json!({"objectId":"o1","files":["rel.txt"]}),json!({"objectId":"o1","files":["/p/../etc/passwd"]}),json!({"objectId":"o1","files":["/p/a"],"backendNodeId":3}),json!({"objectId":1,"files":["/p/a"]})]{
   assert_eq!(reply(r.send_with(ch,with("DOM.setFileInputFiles",bad.clone()),&|_|false,&|v|v=="w1")),no,"{bad}");
  }
  let (view,_,bytes)=dispatch(r.send_with(ch,with("DOM.setFileInputFiles",up.clone()),&|_|false,&|v|v=="w1"));assert_eq!(view,"w1");assert_eq!(bytes["params"],up);
  let down=json!({"url":"https://example.com/a.csv?x=1","path":"/d/workroom-browser-downloads/s/a.csv"});
  assert_eq!(reply(r.send_with(ch,with(DOWNLOAD,down.clone()),&|_|false,&|_|false)),no);
  for bad in [json!({"url":"file:///etc/passwd","path":"/d/a"}),json!({"url":"javascript:alert(1)","path":"/d/a"}),json!({"url":"blob:https://example.com/1","path":"/d/a"}),json!({"url":"https://example.com/a","path":"a.csv"}),json!({"url":"https://example.com/a","path":"/d/../a"}),json!({"url":"https://example.com/a"}),json!({"url":"https://example.com/a","path":"/d/a","open":true})]{
   assert_eq!(reply(r.send_with(ch,with(DOWNLOAD,bad.clone()),&|_|false,&|v|v=="w1")),no,"{bad}");
  }
  // Answered natively: nothing is queued for CEF, so no pending entry is left behind.
  assert_eq!(r.send_with(ch,with(DOWNLOAD,down),&|_|false,&|v|v=="w1"),Plan::Download{view:"w1".into(),id:7,url:"https://example.com/a.csv?x=1".into(),path:"/d/workroom-browser-downloads/s/a.csv".into()});
  // Another view's lock is not this one's.
  assert_eq!(reply(r.send_with(ch,with("DOM.setFileInputFiles",up),&|_|false,&|v|v=="w2")),no);
 }
 #[test] fn send_only_dispatches_allowlisted_methods_and_rewrites_ids(){
  let mut r=Router::default();let ch=open(&mut r,"w1",1,"S");
  for method in ["Input.dispatchTouchEvent","Input.dispatchDragEvent","Input.synthesizeTapGesture","Target.attachToTarget","Target.createTarget","Network.getCookies","Browser.close","Runtime.Evaluate","Target.sendMessageToTarget",""]{
   let e=reply(r.send(ch,cmd(9,method,"S")));assert_eq!(e,json!({"v":1,"t":"msg","ch":ch,"msg":{"id":9,"error":{"code":-32601,"message":"Method not allowed by AgentsToZ."}}}),"{method}");
  }
  for method in ALLOWED.iter().filter(|m|!["Target.detachFromTarget","Page.handleJavaScriptDialog","Input.dispatchMouseEvent","DOM.setFileInputFiles",DOWNLOAD].contains(*m)){
   let (view,id,bytes)=dispatch(r.send(ch,cmd(41,method,"S")));
   assert_eq!(view,"w1");assert!(id>=FIRST_NATIVE_ID);assert_eq!(bytes["id"],id);assert_eq!(bytes["method"],*method);assert_eq!(bytes["sessionId"],"S");
   let (handled,out)=r.observe("w1",json!({"id":id,"result":{},"sessionId":"S"}).to_string().as_bytes());
   assert_eq!(handled,1);assert_eq!(frames(&out),vec![json!({"v":1,"t":"msg","ch":ch,"msg":{"id":41,"result":{},"sessionId":"S"}})]);
   // Consumed: a replayed reply is no longer bridged.
   assert_eq!(r.observe("w1",json!({"id":id,"result":{}}).to_string().as_bytes()).0,0);
  }
 }
 #[test] fn a_dialog_answer_is_only_accepting_the_alert_the_view_holds_for_the_ai(){
  let mut r=Router::default();let ch=open(&mut r,"w1",1,"S");
  let with=|params:Value|{let mut m=cmd(5,"Page.handleJavaScriptDialog","S");m.insert("params".into(),params);m};
  let refused=json!({"v":1,"t":"msg","ch":ch,"msg":{"id":5,"error":{"code":-32601,"message":"Method not allowed by AgentsToZ."}}});
  // No alert held for the AI (a confirm, a prompt, a leave-page dialog, or the person holds the page): always refused.
  assert_eq!(reply(r.send_with(ch,with(json!({"accept":true})),&|_|false,&|_|false)),refused);
  // An alert held for this view: only exactly {accept:true}.
  for bad in [json!({"accept":false}),json!({"accept":true,"promptText":"x"}),json!({"accept":"true"}),json!({}),json!(null),json!([true])]{
   assert_eq!(reply(r.send_with(ch,with(bad.clone()),&|v|v=="w1",&|_|false)),refused,"{bad}");
  }
  let mut bare=cmd(5,"Page.handleJavaScriptDialog","S");assert_eq!(reply(r.send_with(ch,bare.clone(),&|v|v=="w1",&|_|false)),refused);bare.insert("params".into(),json!({"accept":true}));
  // The predicate is asked about this channel's own view, never another's.
  assert_eq!(reply(r.send_with(ch,bare.clone(),&|v|v=="w2",&|_|false)),refused);
  let (view,_,bytes)=dispatch(r.send_with(ch,bare,&|v|v=="w1",&|_|false));assert_eq!(view,"w1");assert_eq!(bytes["params"],json!({"accept":true}));
 }
 #[test] fn the_only_mouse_input_is_a_pointer_move_without_a_button(){
  let mut r=Router::default();let ch=open(&mut r,"w1",1,"S");
  let with=|params:Value|{let mut m=cmd(6,"Input.dispatchMouseEvent","S");m.insert("params".into(),params);m};
  let refused=json!({"v":1,"t":"msg","ch":ch,"msg":{"id":6,"error":{"code":-32601,"message":"Method not allowed by AgentsToZ."}}});
  // A press, a release, a wheel, a move that holds a button, a fractional or negative point, a missing point: refused.
  for bad in [json!({"type":"mousePressed","x":10,"y":10}),json!({"type":"mouseReleased","x":10,"y":10}),json!({"type":"mouseWheel","x":10,"y":10}),
   json!({"type":"mouseMoved","x":10,"y":10,"button":"left"}),json!({"type":"mouseMoved","x":10,"y":10,"buttons":1}),json!({"type":"mouseMoved","x":10,"y":10,"clickCount":1}),
   json!({"type":"mouseMoved","x":10.5,"y":10}),json!({"type":"mouseMoved","x":-1,"y":10}),json!({"type":"mouseMoved","x":100001,"y":10}),json!({"type":"mouseMoved","x":"10","y":10}),
   json!({"type":"mouseMoved","x":10}),json!({"x":10,"y":10}),json!({}),json!(null)]{
   assert_eq!(reply(r.send(ch,with(bad.clone()))),refused,"{bad}");
  }
  assert_eq!(reply(r.send(ch,cmd(6,"Input.dispatchMouseEvent","S"))),refused);
  let (view,_,bytes)=dispatch(r.send(ch,with(json!({"type":"mouseMoved","x":120,"y":48}))));assert_eq!(view,"w1");assert_eq!(bytes["params"],json!({"type":"mouseMoved","x":120,"y":48}));
 }
 /// 「탭 빌려주기」 B3/M6/M10: once a Workroom has a lent tab (or the channel is a lease's own), input reaches only a view the
 /// AI holds. Without any lease (the helpdesk, the frame model) nothing changes, human view or not.
 #[test] fn input_refused_on_person_view(){
  let mut r=Router::default();let ch=open(&mut r,"w1",1,"S");
  let refused=|id:u32|json!({"v":1,"t":"msg","ch":ch,"msg":{"id":id,"error":{"code":-32601,"message":NOT_ALLOWED}}});
  let key=|id:u32|{let mut m=cmd(id,"Input.dispatchKeyEvent","S");m.insert("params".into(),json!({"type":"keyDown","key":"a"}));m};
  let text=|id:u32|{let mut m=cmd(id,"Input.insertText","S");m.insert("params".into(),json!({"text":"x"}));m};
  let hover=|id:u32|{let mut m=cmd(id,"Input.dispatchMouseEvent","S");m.insert("params".into(),json!({"type":"mouseMoved","x":1,"y":2}));m};
  for (i,c) in [key(11),text(12),hover(13)].into_iter().enumerate(){
   let id=11+i as u32;
   // A lease exists in this Workroom and the view is the person's: refused.
   assert_eq!(reply(r.send_gated(ch,c.clone(),&|_|false,&|_|false,&|v|v=="w1")),refused(id));
   // The AI holds the view: forwarded.
   assert_eq!(dispatch(r.send_gated(ch,c.clone(),&|_|false,&|v|v=="w1",&|v|v=="w1")).0,"w1");
   // No lease anywhere (the helpdesk's rich-editor fill, the frame model): unchanged.
   assert_eq!(dispatch(r.send_gated(ch,c,&|_|false,&|_|false,&|_|false)).0,"w1");
  }
  // A lease's own channel: the person's view is out of reach even without any other lease in the Workroom.
  let lease=open_for(&mut r,"w2",2,"L","T1");
  let mut nav=cmd(21,"Page.navigate","L");nav.insert("params".into(),json!({"url":"https://a.example/"}));
  assert_eq!(reply(r.send_gated(lease,nav.clone(),&|_|false,&|_|false,&|_|false))["msg"]["error"]["code"],-32601);
  assert_eq!(dispatch(r.send_gated(lease,nav.clone(),&|_|false,&|v|v=="w2",&|_|false)).0,"w2");
  let mut k=cmd(22,"Input.insertText","L");k.insert("params".into(),json!({"text":"x"}));
  assert_eq!(reply(r.send_gated(lease,k,&|_|false,&|_|false,&|_|false))["msg"]["error"]["code"],-32601);
  // Observing a view the person took back stays possible on a lease channel (review): evaluate is host-guarded.
  assert_eq!(dispatch(r.send_gated(lease,cmd(23,"Runtime.evaluate","L"),&|_|false,&|_|false,&|_|false)).0,"w2");
  // An unanchored channel navigates as before, even in a Workroom with a lease.
  let mut nav_p=cmd(24,"Page.navigate","S");nav_p.insert("params".into(),json!({"url":"https://a.example/"}));
  assert_eq!(dispatch(r.send_gated(ch,nav_p,&|_|false,&|_|false,&|v|v=="w1")).0,"w1");
 }
 #[test] fn a_lease_channel_keeps_its_anchor_and_an_old_channel_has_none(){
  let mut r=Router::default();let old=open(&mut r,"w1",1,"S");let lease=open_for(&mut r,"w2",2,"L","T1");
  assert_eq!(r.channels[&old].anchor,None);assert_eq!(r.channels[&lease].anchor.as_deref(),Some("T1"));
 }
 #[test] fn internal_target_discovery_replies_are_never_claimed(){
  let mut r=Router::default();open(&mut r,"w1",1,"S");
  assert_eq!(r.observe("w1",br#"{"id":1,"result":{"targetInfo":{"targetId":"T"}}}"#),(0,vec![]));
  assert_eq!(r.observe("w1",br#"{"id":2,"result":{}}"#),(0,vec![]));
  // A view without channels is not even parsed.
  assert_eq!(r.observe("other",br#"not json"#),(0,vec![]));
 }
 // Real CEF 156 logs "Failed to parse message: <first bytes>" for every child-session message an observer leaves to it:
 // page origins, URLs and console values would land in cef.log. Child-session traffic is claimed whether or not a
 // channel owns it; root messages (the internal id-1 discovery reply included) still reach CEF's own parsing.
 #[test] fn child_session_messages_are_always_claimed_and_root_messages_never(){
  let mut r=Router::default();
  for raw in [&br#"{"method":"Page.frameResized","params":{},"sessionId":"4E4CFEB1C69F45F32D922D5B833F63A9"}"#[..],br#"{"id":5,"result":{},"sessionId":"S"}"#,br#"{"method":"Runtime.consoleAPICalled","params":{"args":[{"value":"secret"}]},"sessionId":"A.b_c:d-9"}"#]{
   assert_eq!(r.observe("idle",raw),(1,vec![]),"{}",String::from_utf8_lossy(raw));
  }
  for raw in [&br#"{"id":1,"result":{"targetInfo":{"targetId":"T"}}}"#[..],br#"{"method":"Target.detachedFromTarget","params":{"sessionId":"S"}}"#,br#"{"method":"Inspector.detached"}"#,
   br#"{"method":"X.y","params":{},"sessionId":"a b"}"#,br#"{"method":"X.y","params":{},"sessionId":""}"#,br#"{"method":"X.y","params":{"v":","sessionId":"S"}}"#]{
   assert_eq!(r.observe("idle",raw),(0,vec![]),"{}",String::from_utf8_lossy(raw));
  }
  // The same holds on a view with channels: a foreign session's event is claimed, the internal reply is not.
  open(&mut r,"v",1,"S1");
  assert_eq!(r.observe("v",br#"{"method":"Page.frameResized","params":{},"sessionId":"OTHER"}"#),(1,vec![]));
  assert_eq!(r.observe("v",br#"{"id":1,"result":{"targetInfo":{"targetId":"T"}}}"#),(0,vec![]));
 }
 #[test] fn native_ids_start_high_wrap_before_i32_max_and_skip_live_ones(){
  let mut r=Router::default();assert_eq!(r.next_id(),1_000_000);assert_eq!(r.next_id(),1_000_001);
  r.next_native=i32::MAX-1;assert_eq!(r.next_id(),i32::MAX-1);assert_eq!(r.next_id(),1_000_000);
  r.natives.insert(1_000_001,(1,1));r.attaches.insert(1_000_002,Attach{req:1,view:"v".into(),deadline:Instant::now(),orphan:false,anchor:None});
  assert_eq!(r.next_id(),1_000_003);
 }
 #[test] fn sessions_must_belong_to_the_channel_including_announced_descendants(){
  let mut r=Router::default();let a=open(&mut r,"w1",1,"S1");let b=open(&mut r,"w2",2,"S2");
  assert_eq!(reply(r.send(a,cmd(3,"Runtime.evaluate","S2")))["msg"]["error"]["code"],-32001);
  assert_eq!(reply(r.send(a,cmd(3,"Runtime.evaluate","C1")))["msg"]["error"],json!({"code":-32001,"message":"Session is not part of this channel."}));
  // Announced under S1 (envelope already in the set): C1 joins channel a; a grandchild G joins under C1.
  let (handled,out)=r.observe("w1",br#"{"method":"Target.attachedToTarget","params":{"sessionId":"C1","targetInfo":{}},"sessionId":"S1"}"#);
  assert_eq!(handled,1);assert_eq!(frames(&out)[0]["msg"]["params"]["sessionId"],"C1");
  r.observe("w1",br#"{"method":"Target.attachedToTarget","params":{"sessionId":"G"},"sessionId":"C1"}"#);
  dispatch(r.send(a,cmd(4,"Runtime.evaluate","C1")));dispatch(r.send(a,cmd(5,"Runtime.evaluate","G")));
  assert_eq!(reply(r.send(b,cmd(6,"Runtime.evaluate","C1")))["msg"]["error"]["code"],-32001);
  // A root-level announcement, or one from another view, adds nothing.
  r.observe("w1",br#"{"method":"Target.attachedToTarget","params":{"sessionId":"X"}}"#);
  r.observe("w2",br#"{"method":"Target.attachedToTarget","params":{"sessionId":"Y"},"sessionId":"S1"}"#);
  assert_eq!(reply(r.send(a,cmd(7,"Runtime.evaluate","X")))["msg"]["error"]["code"],-32001);
  assert_eq!(reply(r.send(a,cmd(7,"Runtime.evaluate","Y")))["msg"]["error"]["code"],-32001);
  // Events of channel sessions are forwarded byte-for-byte; others are not.
  let (_,out)=r.observe("w1",br#"{"method":"Runtime.consoleAPICalled","params":{"n":1.5},"sessionId":"G"}"#);
  assert_eq!(out,vec![Out::Msg{ch:a,frame:format!(r#"{{"v":1,"t":"msg","ch":{a},"msg":{{"method":"Runtime.consoleAPICalled","params":{{"n":1.5}},"sessionId":"G"}}}}"#).into_bytes()}]);
  assert_eq!(r.observe("w1",br#"{"method":"Runtime.consoleAPICalled","params":{},"sessionId":"S2"}"#),(1,vec![]));
  // Detaching C1 forgets its subtree.
  r.observe("w1",br#"{"method":"Target.detachedFromTarget","params":{"sessionId":"C1"},"sessionId":"S1"}"#);
  assert_eq!(reply(r.send(a,cmd(8,"Runtime.evaluate","G")))["msg"]["error"]["code"],-32001);
  dispatch(r.send(a,cmd(9,"Runtime.evaluate","S1")));
 }
 #[test] fn detach_from_target_only_reaches_descendants(){
  let mut r=Router::default();let ch=open(&mut r,"w1",1,"S");
  r.observe("w1",br#"{"method":"Target.attachedToTarget","params":{"sessionId":"C"},"sessionId":"S"}"#);
  let with_params=|id:u32,params:Value|{let mut m=cmd(id,"Target.detachFromTarget","S");m.insert("params".into(),params);m};
  assert_eq!(reply(r.send(ch,with_params(1,json!({"sessionId":"S"}))))["msg"]["error"]["code"],-32601);
  assert_eq!(reply(r.send(ch,cmd(2,"Target.detachFromTarget","S")))["msg"]["error"]["code"],-32601);
  assert_eq!(reply(r.send(ch,with_params(3,json!({"targetId":"T"}))))["msg"]["error"]["code"],-32601);
  assert_eq!(reply(r.send(ch,with_params(4,json!({"sessionId":"C","targetId":"T"}))))["msg"]["error"]["code"],-32601);
  assert_eq!(reply(r.send(ch,with_params(5,json!({"sessionId":"Z"}))))["msg"]["error"]["code"],-32001);
  let (_,_,bytes)=dispatch(r.send(ch,with_params(6,json!({"sessionId":"C"}))));assert_eq!(bytes["params"],json!({"sessionId":"C"}));
 }
 #[test] fn pending_budget_is_32_per_channel_and_unaccepted_commands_fail_closed(){
  let mut r=Router::default();let ch=open(&mut r,"w1",1,"S");
  let ids:Vec<i32>=(1..=32).map(|n|dispatch(r.send(ch,cmd(n,"Runtime.evaluate","S"))).1).collect();
  assert_eq!(reply(r.send(ch,cmd(33,"Runtime.evaluate","S"))),json!({"v":1,"t":"msg","ch":ch,"msg":{"id":33,"error":{"code":-32000,"message":"Native browser queue full."}}}));
  assert_eq!(frames(&r.not_accepted(ids[0])),vec![json!({"v":1,"t":"msg","ch":ch,"msg":{"id":1,"error":{"code":-32002,"message":"Native browser did not accept the command."}}})]);
  dispatch(r.send(ch,cmd(34,"Runtime.evaluate","S")));
  assert_eq!(r.send(ch+1,cmd(1,"Runtime.evaluate","S")),Plan::Drop);
 }
 #[test] fn channel_limits_are_4_per_view_and_48_total_including_pending_attaches(){
  let mut r=Router::default();let now=Instant::now();
  for n in 0..3{open(&mut r,"v",n+1,&format!("S{n}"));}
  r.begin_attach(9,"v",now).unwrap();assert_eq!(r.begin_attach(10,"v",now),Err("channel-limit"));
  let mut r=Router::default();
  for n in 0..47{open(&mut r,&format!("v{}",n/4),n+1,&format!("S{n}"));}
  r.begin_attach(99,"fresh",now).unwrap();assert_eq!(r.begin_attach(100,"fresh2",now),Err("channel-limit"));
  // A timed-out (orphaned) attach no longer counts.
  r.expire(now+ATTACH_DEADLINE);r.begin_attach(101,"fresh2",now).unwrap();
 }
 #[test] fn attach_replies_refusals_timeouts_and_late_sessions(){
  let mut r=Router::default();let now=Instant::now();
  let id=r.begin_attach(5,"v",now).unwrap();
  let (handled,out)=r.observe("v",json!({"id":id,"error":{"code":-32000,"message":"Not allowed"}}).to_string().as_bytes());
  assert_eq!(handled,1);assert_eq!(frames(&out),vec![json!({"v":1,"t":"refused","req":5,"code":"native-attach-refused"})]);
  let id=r.begin_attach(6,"v",now).unwrap();assert_eq!(frames(&r.attach_not_sent(id)),vec![json!({"v":1,"t":"refused","req":6,"code":"native-attach-refused"})]);
  let id=r.begin_attach(7,"v",now).unwrap();
  assert!(r.expire(now+Duration::from_secs(4)).is_empty());
  assert_eq!(frames(&r.expire(now+ATTACH_DEADLINE)),vec![json!({"v":1,"t":"refused","req":7,"code":"timeout"})]);
  assert!(r.expire(now+ATTACH_DEADLINE*2).is_empty());
  // The late success is dropped by destroying that session; no channel appears.
  let (handled,out)=r.observe("v",json!({"id":id,"result":{"sessionId":"LATE"}}).to_string().as_bytes());
  assert_eq!((handled,detaches(&out),frames(&out)),(1,vec![("v".into(),"LATE".into())],vec![]));
  assert!(r.channels.is_empty());
  // A reply observed on another view is not this attach.
  let id=r.begin_attach(8,"v",now).unwrap();assert_eq!(r.observe("w",json!({"id":id,"result":{"sessionId":"Q"}}).to_string().as_bytes()).0,0);
 }
 #[test] fn closing_paths_emit_reasons_and_list_sessions_to_destroy(){
  let mut r=Router::default();let a=open(&mut r,"v",1,"S1");let b=open(&mut r,"v",2,"S2");let c=open(&mut r,"w",3,"S3");
  let pending=dispatch(r.send(a,cmd(1,"Runtime.evaluate","S1"))).1;
  let out=r.detach(a);assert_eq!(frames(&out),vec![json!({"v":1,"t":"closed","ch":a,"reason":"detached"})]);assert_eq!(detaches(&out),vec![("v".into(),"S1".into())]);
  assert!(r.detach(a).is_empty());
  // A reply for a closed channel is no longer bridged.
  assert_eq!(r.observe("v",json!({"id":pending,"result":{}}).to_string().as_bytes()).0,0);
  // Root detachedFromTarget for S2: forward that event, then target-closed; nothing to destroy.
  let event=br#"{"method":"Target.detachedFromTarget","params":{"sessionId":"S2","targetId":"T"}}"#;
  let (handled,out)=r.observe("v",event);assert_eq!(handled,0);
  assert_eq!(frames(&out),vec![json!({"v":1,"t":"msg","ch":b,"msg":parse(event)}),json!({"v":1,"t":"closed","ch":b,"reason":"target-closed"})]);assert!(detaches(&out).is_empty());
  let d=open(&mut r,"w",4,"S4");let late=r.begin_attach(9,"w",Instant::now()).unwrap();
  let out=r.view_gone("w","agent-detached");
  assert_eq!(frames(&out),vec![json!({"v":1,"t":"closed","ch":c,"reason":"agent-detached"}),json!({"v":1,"t":"closed","ch":d,"reason":"agent-detached"}),json!({"v":1,"t":"refused","req":9,"code":"native-attach-refused"})]);
  assert!(detaches(&out).is_empty());assert!(!r.attaches.contains_key(&late));
  let e=open(&mut r,"x",5,"S5");r.begin_attach(10,"x",Instant::now()).unwrap();
  assert_eq!(frames(&r.view_gone("x","target-closed")),vec![json!({"v":1,"t":"closed","ch":e,"reason":"target-closed"}),json!({"v":1,"t":"refused","req":10,"code":"view-closed"})]);
  let f=open(&mut r,"y",6,"S6");let g=open(&mut r,"z",7,"S7");let inflight=r.begin_attach(11,"z",Instant::now()).unwrap();
  let out=r.drain(Some("replaced"));
  assert_eq!(frames(&out),vec![json!({"v":1,"t":"closed","ch":f,"reason":"replaced"}),json!({"v":1,"t":"closed","ch":g,"reason":"replaced"})]);
  assert_eq!(detaches(&out),vec![("y".into(),"S6".into()),("z".into(),"S7".into())]);
  let out=r.observe("z",json!({"id":inflight,"result":{"sessionId":"S8"}}).to_string().as_bytes()).1;assert_eq!(detaches(&out),vec![("z".into(),"S8".into())]);
  let h=open(&mut r,"y",12,"S9");let out=r.drain(None);assert!(frames(&out).is_empty());assert_eq!(detaches(&out),vec![("y".into(),"S9".into())]);let _=h;
 }
 #[test] fn oversized_messages_close_only_their_channel(){
  let mut r=Router::default();let a=open(&mut r,"v",1,"S1");let b=open(&mut r,"v",2,"S2");
  let big=format!(r#"{{"method":"Page.screencastFrame","params":{{"data":"{}"}},"sessionId":"S1"}}"#,"A".repeat(MAX_FRAME));
  let (handled,out)=r.observe("v",big.as_bytes());assert_eq!(handled,1);
  assert_eq!(frames(&out),vec![json!({"v":1,"t":"closed","ch":a,"reason":"limit"})]);assert_eq!(detaches(&out),vec![("v".into(),"S1".into())]);
  let id=dispatch(r.send(b,cmd(3,"Page.captureScreenshot","S2"))).1;
  let big=format!(r#"{{"id":{id},"result":{{"data":"{}"}},"sessionId":"S2"}}"#,"A".repeat(MAX_FRAME));
  let (handled,out)=r.observe("v",big.as_bytes());assert_eq!(handled,1);
  assert_eq!(frames(&out),vec![json!({"v":1,"t":"closed","ch":b,"reason":"limit"})]);assert_eq!(detaches(&out),vec![("v".into(),"S2".into())]);
 }
 #[test] fn descendant_sessions_are_bounded_per_channel(){
  let mut r=Router::default();let ch=open(&mut r,"v",1,"S");
  for n in 1..SESSIONS_PER_CHANNEL{r.observe("v",json!({"method":"Target.attachedToTarget","params":{"sessionId":format!("C{n}")},"sessionId":"S"}).to_string().as_bytes());}
  let out=r.observe("v",br#"{"method":"Target.attachedToTarget","params":{"sessionId":"ONE-TOO-MANY"},"sessionId":"S"}"#).1;
  assert_eq!(frames(&out)[1],json!({"v":1,"t":"closed","ch":ch,"reason":"limit"}));assert!(r.sessions.is_empty());
 }
 #[test] fn an_undecodable_bridged_reply_still_ends_its_command(){
  let mut r=Router::default();let ch=open(&mut r,"v",1,"S");let id=dispatch(r.send(ch,cmd(77,"Runtime.evaluate","S"))).1;
  // Invalid UTF-8 (a lone surrogate escape is decodable: see lone_surrogates_in_page_text_are_forwarded_byte_for_byte).
  let mut raw=format!(r#"{{"id":{id},"result":{{"result":{{"type":"string","value":""#).into_bytes();raw.push(0xff);raw.extend_from_slice(br#""}},"sessionId":"S"}"#);
  let (handled,out)=r.observe("v",&raw);assert_eq!(handled,1);
  assert!(serde_json::from_slice::<Value>(&tolerant(&raw)).is_err(),"undecodable even with lone surrogates tolerated, so this path is reachable");
  assert_eq!(frames(&out),vec![json!({"v":1,"t":"msg","ch":ch,"msg":{"id":77,"error":{"code":-32003,"message":"Native browser reply could not be decoded."}}})]);
  assert!(r.channels[&ch].pending.is_empty());
 }
 #[test] fn targets_lists_only_live_known_pages_with_exactly_five_keys(){
  let tabs=json!([
   {"tab":"main","title":"One","targetId":"T1","url":"https://a.example/","closed":false,"closing":false,"profileKey":"p","visible":true},
   {"tab":"b","title":"Gone","targetId":"T2","url":"https://b.example/","closed":true,"closing":false},
   {"tab":"c","title":"Closing","targetId":"T3","url":"https://c.example/","closed":false,"closing":true},
   {"tab":"d","title":"Unknown","targetId":null,"url":"https://d.example/","closed":false,"closing":false},
   {"tab":"e","title":"Long","targetId":"T5","url":format!("https://e.example/{}","é".repeat(MAX_URL)),"closed":false,"closing":false},
  ]);
  let f=parse(&targets(4,&tabs));assert_eq!(f["req"],4);assert_eq!(f["t"],"targets");
  assert_eq!(f["targets"][0],json!({"targetId":"T1","type":"page","url":"https://a.example/","title":"One","tab":"main"}));
  assert_eq!(f["targets"].as_array().unwrap().len(),2);assert!(f["targets"][1]["url"].as_str().unwrap().len()<=MAX_URL);
  let many=Value::Array((0..20).map(|n|json!({"title":"","targetId":format!("T{n}"),"url":null,"closed":false,"closing":false})).collect());
  // Every tab a Workroom can hold (16), never more.
  assert_eq!(parse(&targets(1,&many))["targets"].as_array().unwrap().len(),16);assert_eq!(MAX_TARGETS,16);
  // Nothing else from the native status (profile, visibility, any endpoint) leaks into a target entry.
  // The native tab name (`main`, `t…`, `ai<n>`) lets the sidecar find the AI tab it just opened by name (T2).
  for t in f["targets"].as_array().unwrap(){let mut keys:Vec<&str>=t.as_object().unwrap().keys().map(String::as_str).collect();keys.sort();assert_eq!(keys,["tab","targetId","title","type","url"]);}
  // A tab name that is not native's own shape never travels (it is left out, the entry stays).
  let odd=json!([{"tab":"Main Tab","title":"","targetId":"T9","url":null,"closed":false,"closing":false}]);
  assert_eq!(parse(&targets(1,&odd))["targets"][0]["tab"],"main");
  assert_eq!(parse(&targets(4,&tabs)).as_object().unwrap().len(),4);
 }
 #[test] fn a_full_queue_ends_the_link_and_destroys_every_session(){
  let (mine,peer)=UnixStream::pair().unwrap();let (tx,rx)=mpsc::sync_channel(1);
  let mut b=Bridge::default();b.install(Link::new(1,tx,mine));
  open(&mut b.router,"v",1,"S1");open(&mut b.router,"w",2,"S2");
  b.emit(b"{}".to_vec());assert!(b.link.is_some());
  b.emit(b"{}".to_vec());assert!(b.link.is_none()&&b.router.channels.is_empty());
  assert_eq!(b.deferred,vec![("v".to_string(),"S1".to_string()),("w".to_string(),"S2".to_string())]);
  let mut byte=[0u8;1];assert_eq!((&peer).read(&mut byte).unwrap(),0);drop(rx);
 }
 #[test] fn engine_shutdown_releases_the_link_before_cef_is_called(){
  let (mine,mut peer)=UnixStream::pair().unwrap();
  peer.set_read_timeout(Some(Duration::from_secs(1))).unwrap();
  let (tx,rx)=mpsc::sync_channel(1);
  let mut b=Bridge::default();
  b.install(Link::new(1,tx,mine));
  open(&mut b.router,"v",1,"S");
  b.posted=true;

  b.stop();

  assert!(!b.current(1));
  assert!(b.router.channels.is_empty()&&b.deferred.is_empty()&&!b.posted);
  assert_eq!(peer.read(&mut [0]).unwrap(),0);
  assert!(matches!(rx.try_recv(),Err(mpsc::TryRecvError::Disconnected)));
 }
 fn flood(b:&mut Bridge,view:&str,session:&str,count:usize){
  let event=format!(r#"{{"method":"Runtime.consoleAPICalled","params":{{"args":[]}},"sessionId":"{session}"}}"#);
  for _ in 0..count{let (_,out)=b.router.observe(view,event.as_bytes());b.apply(out);}
 }
 // One page logging while the sidecar is busy (nothing drains the queue here) ends only its own channel: `limit`, its S
 // destroyed. The shared link, every other Workroom's channel and the control frames keep going.
 #[test] fn a_flooding_channel_ends_alone_and_the_link_stays(){
  let (mine,_peer)=UnixStream::pair().unwrap();let (tx,rx)=mpsc::sync_channel(WRITE_QUEUE);
  let mut b=Bridge::default();b.install(Link::new(1,tx,mine));
  let a=open(&mut b.router,"v",1,"S1");let other=open(&mut b.router,"w",2,"S2");
  flood(&mut b,"v","S1",WRITE_QUEUE+1);
  assert!(b.link.is_some(),"one channel's flood never ends the link");
  assert!(!b.router.channels.contains_key(&a)&&b.router.channels.contains_key(&other));
  assert_eq!(b.deferred,vec![("v".to_string(),"S1".to_string())]);
  flood(&mut b,"w","S2",1);b.emit(refused(9,"timeout"));assert!(b.link.is_some());
  let sent:Vec<Value>=rx.try_iter().map(|q|parse(&q.frame)).collect();
  assert_eq!(sent.len(),CHANNEL_QUEUE+3);
  assert!(sent[..CHANNEL_QUEUE].iter().all(|f|f["t"]=="msg"&&f["ch"]==a));
  assert_eq!(sent[CHANNEL_QUEUE],json!({"v":1,"t":"closed","ch":a,"reason":"limit"}));
  assert_eq!((sent[CHANNEL_QUEUE+1]["t"].clone(),sent[CHANNEL_QUEUE+1]["ch"].clone()),(json!("msg"),json!(other)));
  assert_eq!(sent[CHANNEL_QUEUE+2],json!({"v":1,"t":"refused","req":9,"code":"timeout"}));
  // Written (here: received) frames give their slots back: the channel may queue its whole share again.
  flood(&mut b,"w","S2",CHANNEL_QUEUE);assert!(b.router.channels.contains_key(&other));
 }
 // Channels that together spend the shared event budget end one by one; control frames still have their reserve, and
 // only a peer that stops reading even those loses the link.
 #[test] fn control_frames_keep_their_reserve_past_the_shared_event_budget(){
  let (mine,_peer)=UnixStream::pair().unwrap();let (tx,rx)=mpsc::sync_channel(WRITE_QUEUE);
  let mut b=Bridge::default();b.install(Link::new(1,tx,mine));
  let chs:Vec<u32>=(0..3u32).map(|n|open(&mut b.router,&format!("v{n}"),n+1,&format!("S{n}"))).collect();
  flood(&mut b,"v0","S0",CHANNEL_QUEUE);flood(&mut b,"v1","S1",WRITE_QUEUE-CONTROL_RESERVE-CHANNEL_QUEUE);
  assert_eq!(b.router.channels.len(),3);
  flood(&mut b,"v2","S2",1);assert!(b.link.is_some()&&!b.router.channels.contains_key(&chs[2]));
  for req in 1..CONTROL_RESERVE as u32{b.emit(refused(req,"timeout"));}
  assert!(b.link.is_some(),"the reserve holds every control frame");
  b.emit(refused(99,"timeout"));assert!(b.link.is_none(),"a peer that stopped reading even control frames has lost the link");
  drop(rx);
 }
 // A sidecar whose JS thread is busy (a synchronous child process, a large parse) is not a dead peer: the writer waits
 // for it as long as it lives, and its death fails the write.
 #[test] fn the_writer_has_no_stall_deadline(){
  let (mine,peer)=UnixStream::pair().unwrap();let probe=mine.try_clone().unwrap();
  let (tx,rx)=mpsc::channel::<Box<dyn FnOnce()+Send>>();let tx=Mutex::new(tx);
  serve_link(mine,Arc::new(move|task|{let _=tx.lock().unwrap().send(task);}));
  assert_eq!(probe.write_timeout().unwrap(),None);
  drop(peer);pump(&rx);
 }
 // Chromium escapes every non-ASCII UTF-16 unit, so page text cut inside a pair (the host's snapshot slices by units) or a
 // `window.name='\uD800'` reaches the observer as a lone `\ud800`. Such replies and events still flow, byte-for-byte.
 #[test] fn lone_surrogates_in_page_text_are_forwarded_byte_for_byte(){
  let mut r=Router::default();let ch=open(&mut r,"v",1,"S");let id=dispatch(r.send(ch,cmd(77,"Page.getFrameTree","S"))).1;
  let reply=format!(r#"{{"id":{id},"result":{{"frameTree":{{"frame":{{"id":"F","name":"\ud800","url":"https://a.example/"}}}}}},"sessionId":"S"}}"#);
  assert!(serde_json::from_slice::<Value>(reply.as_bytes()).is_err(),"serde alone refuses lone surrogates");
  let (handled,out)=r.observe("v",reply.as_bytes());assert_eq!(handled,1);
  let expected=format!(r#"{{"v":1,"t":"msg","ch":{ch},"msg":{{"id":77,"result":{{"frameTree":{{"frame":{{"id":"F","name":"\ud800","url":"https://a.example/"}}}}}},"sessionId":"S"}}}}"#);
  assert_eq!(out,vec![Out::Msg{ch,frame:expected.into_bytes()}]);assert!(r.channels[&ch].pending.is_empty());
  let event=br#"{"method":"Page.frameNavigated","params":{"frame":{"id":"F","name":"\udc00\ud83d\ude00\ud83d","url":"https://b.example/"}},"sessionId":"S"}"#;
  assert_eq!(r.observe("v",event),(1,vec![Out::Msg{ch,frame:raw_msg(ch,event)}]));
  // A frame announced with such a title still joins the channel.
  r.observe("v",br#"{"method":"Target.attachedToTarget","params":{"sessionId":"C","targetInfo":{"title":"\ud800"}},"sessionId":"S"}"#);
  dispatch(r.send(ch,cmd(78,"Runtime.evaluate","C")));
  // A reply whose id is not written first is re-encoded instead (lone surrogates become U+FFFD), never lost.
  let id=dispatch(r.send(ch,cmd(79,"Runtime.evaluate","S"))).1;
  let (_,out)=r.observe("v",format!(r#"{{"result":{{"value":"\ud800"}},"id":{id},"sessionId":"S"}}"#).as_bytes());
  assert_eq!(frames(&out),vec![json!({"v":1,"t":"msg","ch":ch,"msg":{"id":79,"result":{"value":"\u{fffd}"},"sessionId":"S"}})]);
 }
 #[test] fn only_unpaired_surrogate_escapes_are_neutralized_for_parsing(){
  assert!(matches!(tolerant(br#"{"a":"\ud83d\ude00 \u00e9 \\ud800 \\\""}"#),Cow::Borrowed(_)));
  assert_eq!(&*tolerant(br#"["\ud800","\udc00x","\ud83d\ud83d\ude00","\uDBFF","\u+800","\ud8"]"#),br#"["\ufffd","\ufffdx","\ufffd\ud83d\ude00","\ufffd","\u+800","\ud8"]"#);
 }
 #[test] fn a_newer_link_replaces_the_older_one_after_closing_its_channels(){
  let (one,_p1)=UnixStream::pair().unwrap();let (two,_p2)=UnixStream::pair().unwrap();let (tx1,rx1)=mpsc::sync_channel(8);let (tx2,_rx2)=mpsc::sync_channel(8);
  let mut b=Bridge::default();b.install(Link::new(5,tx1,one));let ch=open(&mut b.router,"v",1,"S");
  b.install(Link::new(6,tx2,two));
  assert_eq!(parse(&rx1.try_recv().unwrap().frame),json!({"v":1,"t":"closed","ch":ch,"reason":"replaced"}));
  assert!(rx1.recv().is_err(),"old sender dropped so its writer exits");assert!(b.current(6)&&!b.current(5));
  assert_eq!(b.deferred,vec![("v".to_string(),"S".to_string())]);
  // An older generation never displaces the live one; a stale close is ignored.
  let (three,p3)=UnixStream::pair().unwrap();let (tx3,_rx3)=mpsc::sync_channel(8);b.install(Link::new(4,tx3,three));assert!(b.current(6));
  let mut byte=[0u8;1];assert_eq!((&p3).read(&mut byte).unwrap(),0);
  b.link_closed(5);assert!(b.current(6));b.link_closed(6);assert!(b.link.is_none());
 }
 // The real link: frames posted to this thread (standing in for the UI thread), framing, replies and close-on-violation.
 fn serve()->(UnixStream,mpsc::Receiver<Box<dyn FnOnce()+Send>>){
  let (mine,peer)=UnixStream::pair().unwrap();let (tx,rx)=mpsc::channel::<Box<dyn FnOnce()+Send>>();let tx=Mutex::new(tx);
  serve_link(mine,Arc::new(move|task|{let _=tx.lock().unwrap().send(task);}));(peer,rx)
 }
 fn pump(rx:&mpsc::Receiver<Box<dyn FnOnce()+Send>>){while let Ok(task)=rx.recv_timeout(Duration::from_millis(200)){task();}}
 fn write(peer:&mut UnixStream,payload:&[u8]){peer.write_all(&(payload.len() as u32).to_be_bytes()).unwrap();peer.write_all(payload).unwrap();}
 // macOS refuses setsockopt (EINVAL) once the other end shut the socket down; the read below then sees EOF.
 fn read(peer:&mut UnixStream)->Option<Value>{let _=peer.set_read_timeout(Some(Duration::from_secs(2)));let mut n=[0u8;4];peer.read_exact(&mut n).ok()?;let mut body=vec![0;u32::from_be_bytes(n) as usize];peer.read_exact(&mut body).ok()?;Some(parse(&body))}
 #[test] fn link_answers_in_order_and_refuses_without_an_engine(){
  let (mut peer,rx)=serve();
  write(&mut peer,br#"{"v":1,"t":"list","req":1,"workroom":"session-1234"}"#);
  write(&mut peer,br#"{"v":1,"t":"attach","req":2,"workroom":"bad/room","target":"T"}"#);
  write(&mut peer,br#"{"v":1,"t":"attach","req":3,"workroom":"session-1234","target":"T"}"#);
  write(&mut peer,br#"{"v":1,"t":"list","req":4,"workroom":"short"}"#);
  write(&mut peer,br#"{"v":1,"t":"detach","ch":9}"#);
  write(&mut peer,br#"{"v":1,"t":"send","ch":9,"msg":{"id":1,"method":"Runtime.evaluate","sessionId":"S"}}"#);
  write(&mut peer,br#"{"v":1,"t":"list","req":5,"workroom":"session-1234"}"#);
  write(&mut peer,br#"{"v":1,"t":"open","req":6,"workroom":"session-1234"}"#);
  write(&mut peer,br#"{"v":1,"t":"open","req":7,"workroom":"bad/room"}"#);
  write(&mut peer,br#"{"v":1,"t":"close","req":8,"workroom":"session-1234","target":"T"}"#);
  pump(&rx);
  assert_eq!(read(&mut peer),Some(json!({"v":1,"t":"refused","req":1,"code":"engine-unavailable"})));
  assert_eq!(read(&mut peer),Some(json!({"v":1,"t":"refused","req":2,"code":"invalid-request"})));
  assert_eq!(read(&mut peer),Some(json!({"v":1,"t":"refused","req":3,"code":"engine-unavailable"})));
  assert_eq!(read(&mut peer),Some(json!({"v":1,"t":"refused","req":4,"code":"invalid-request"})));
  // Unknown channels are ignored (detach is idempotent); the next reply is req 5.
  assert_eq!(read(&mut peer),Some(json!({"v":1,"t":"refused","req":5,"code":"engine-unavailable"})));
  // An AI background tab without an engine: refused, never a crash or a silent drop.
  assert_eq!(read(&mut peer),Some(json!({"v":1,"t":"refused","req":6,"code":"engine-unavailable"})));
  assert_eq!(read(&mut peer),Some(json!({"v":1,"t":"refused","req":7,"code":"invalid-request"})));
  assert_eq!(read(&mut peer),Some(json!({"v":1,"t":"refused","req":8,"code":"engine-unavailable"})));
  drop(peer);pump(&rx);assert!(BRIDGE.with(|b|b.borrow().link.is_none()));
 }
 #[test] fn link_closes_on_a_violation_or_a_bad_length(){
  for bad in [&br#"{"v":1,"t":"list","req":1,"workroom":"session-1234","debuggerPort":1}"#[..],br#"{"v":2}"#,b"\xff\xfe"]{
   let (mut peer,rx)=serve();write(&mut peer,bad);pump(&rx);
   assert_eq!(read(&mut peer),None);assert!(BRIDGE.with(|b|b.borrow().link.is_none()));
  }
  for length in [0u32,1,(MAX_FRAME+1) as u32]{
   let (mut peer,rx)=serve();peer.write_all(&length.to_be_bytes()).unwrap();pump(&rx);assert_eq!(read(&mut peer),None);
  }
 }
 #[test] fn a_restarted_sidecar_link_replaces_the_old_one(){
  let (mut old,rx1)=serve();pump(&rx1);let (mut new,rx2)=serve();pump(&rx2);
  assert_eq!(read(&mut old),None,"replaced link is shut down");
  write(&mut new,br#"{"v":1,"t":"list","req":2,"workroom":"session-1234"}"#);pump(&rx1);pump(&rx2);
  assert_eq!(read(&mut new),Some(json!({"v":1,"t":"refused","req":2,"code":"engine-unavailable"})));
 }
}
