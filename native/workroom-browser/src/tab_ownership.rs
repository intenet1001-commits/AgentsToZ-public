//! Per-tab AI ownership of the embedded browser (「탭 빌려주기」, stage 0). Pure rules: no CEF types, no engine.
//!
//! Two models live side by side until stage 3:
//! - The **frame model** (Workroom frame, today's hub): a tabless `lock` hands every tab of a Workroom to the AI at once.
//!   Such views are `!human` but not `lease_locked`; whether a Workroom is "whole-locked" is derived each time from its
//!   live views (never stored, so lock → close → open gives the person a human tab).
//! - The **lease model** (stage 1 hub): a per-tab `lock{tab}` lends one tab. It is `!human && lease_locked`, and only a
//!   per-tab `unlock{tab}` gives it back: a tabless lock or unlock never touches it.
//!
//! `lease_anchor` names the lent tab's own target, for the lent tab and for each `ai<n>` tab opened with that anchor.

/// What native knows about one view, as far as ownership goes.
#[derive(Clone,Copy,Default,Debug,PartialEq)]
pub(crate) struct Facts<'a>{
 pub human:bool,pub lease_locked:bool,pub agent_tab:bool,pub closed:bool,pub closing:bool,pub secret_protected:bool,
 /// A login popup or a popup window still being created.
 pub popups:bool,
 /// A confirm, prompt or leave-page question held for the person (never answered by the AI).
 pub held_dialog:bool,
 /// `atz_container_visible`: shown in a window. Not "in front": a background or non-key window is visible too.
 pub visible:bool,
 pub lease_anchor:Option<&'a str>,
}
impl Facts<'_>{
 /// Neither closed nor closing.
 pub(crate) fn live(&self)->bool{!self.closed&&!self.closing}
}

/// The person's message when a tab cannot be lent (reused from the tabless lock).
pub(crate) const LOCK_POPUP:&str="Close the login popup or protected browser before handing control to AI.";
pub(crate) const LOCK_CLOSING:&str="Browser is closing.";
pub(crate) const CLOSE_LEASED:&str="An AI holds a tab of this browser. Take it back first.";
pub(crate) const CLOSE_AI_TAB:&str="An AI holds this tab. Take it back first.";
pub(crate) const OPEN_AI_TAB:&str="AI tabs open only through the AI link.";
/// `protect_profile` refusal: another view of this profile is held by an AI (src-tauri keeps it apart from `human-turn`).
pub(crate) const PROTECT_AI_IN_PROFILE:&str="ai-in-profile";
pub(crate) const TABS_PER_WORKROOM:usize=16;
pub(crate) const AGENT_TABS_PER_WORKROOM:usize=4;
/// Private-link refusal codes this module answers (lib.rs `link_refusal` holds the full list).
pub(crate) const NOT_HELD:&str="not-held";
pub(crate) const VIEW_CLOSED:&str="view-closed";
pub(crate) const VIEW_NOT_FOUND:&str="view-not-found";
pub(crate) const TAB_LIMIT:&str="tab-limit";

#[derive(Clone,Copy,Debug,PartialEq)]
pub(crate) enum DialogKind{Alert,Confirm,Prompt,BeforeUnload}
#[derive(Clone,Copy,Debug,PartialEq)]
pub(crate) enum DialogPlan{
 /// CEF's own dialog, exactly as before this change.
 Cef,
 /// An alert held for the AI without a window (the AI may accept it; a person who takes control answers it).
 HoldAlert,
 /// A confirm, prompt or leave-page question held without a window until the person holds and sees the tab.
 HoldForPerson,
}

/// Why a per-tab `lock` is refused, or None.
pub(crate) fn tab_lock_refusal(f:&Facts)->Option<&'static str>{
 if !f.live(){return Some(LOCK_CLOSING);}
 if f.popups||f.secret_protected{return Some(LOCK_POPUP);}
 None
}
/// A per-tab `lock`: only that view changes.
pub(crate) fn lock_tab<'a>(f:Facts<'a>,anchor:Option<&'a str>)->Facts<'a>{Facts{human:false,lease_locked:true,lease_anchor:anchor.or(f.lease_anchor),..f}}
/// A per-tab `unlock`: the lease ends; the view is the person's unless the whole Workroom is still locked (frame model).
pub(crate) fn unlock_tab<'a>(f:Facts<'a>,whole_locked:bool)->Facts<'a>{Facts{human:!whole_locked,lease_locked:false,lease_anchor:None,..f}}
/// Whether a tabless `lock`/`unlock` acts on this view: never on a lent tab (B2).
pub(crate) fn tabless_touches(f:&Facts)->bool{!f.lease_locked}
/// Tabless `lock`/`unlock` over a Workroom's views (`locked`: the op is `lock`). lib.rs applies the same rule view by
/// view through `tabless_touches`; this whole-slice form states it for the tests.
#[cfg(test)]
pub(crate) fn tabless<'a>(views:&[Facts<'a>],locked:bool)->Vec<Facts<'a>>{views.iter().map(|f|if tabless_touches(f){Facts{human:!locked,..*f}}else{*f}).collect()}
/// The Workroom is locked whole (frame model): a live view that is not a lease is held by the AI. Derived, never stored.
pub(crate) fn whole_locked(views:&[Facts])->bool{views.iter().any(|f|f.live()&&!f.lease_locked&&!f.human)}
/// A new view's (human, lease_locked). A person's tab is the person's unless the Workroom is whole-locked; an `ai<n>` tab
/// is born locked, and a lease only when it was opened with an anchor.
pub(crate) fn new_tab_state(agent_tab:bool,whole_locked:bool,lease:bool)->(bool,bool){if agent_tab{(false,lease)}else{(!whole_locked,false)}}
/// An `ai<n>` tab counts toward the AI's tab limit only while an AI holds it: a folded `ai1` is the person's (C1).
pub(crate) fn agent_count_counts(f:&Facts)->bool{f.agent_tab&&!f.human}
/// Whether `agent_open` may add an AI tab. `live`: the Workroom's live views (anchor included). With an anchor (a lease),
/// the anchor must be lent and open; the person's other tabs do not matter. Without one, the old rule: every live tab
/// must be held by the AI.
pub(crate) fn agent_open_check(anchor:Option<&Facts>,live:&[Facts])->Result<(),&'static str>{
 let live:Vec<&Facts>=live.iter().filter(|f|f.live()).collect();
 match anchor{
  Some(a)=>{
   if !a.live(){return Err(VIEW_CLOSED);}
   if a.human||!a.lease_locked||a.secret_protected||a.popups{return Err(NOT_HELD);}
  },
  None=>{
   if live.is_empty(){return Err(VIEW_NOT_FOUND);}
   if live.iter().any(|f|f.human||f.secret_protected||f.popups){return Err(NOT_HELD);}
  },
 }
 if live.len()>=TABS_PER_WORKROOM||live.iter().filter(|f|agent_count_counts(f)).count()>=AGENT_TABS_PER_WORKROOM{return Err(TAB_LIMIT);}
 Ok(())
}
/// A Tauri (person/panel) `open`: never the creation of a new `ai<n>` view; an existing one (a folded AI tab the person
/// now navigates) stays reachable.
pub(crate) fn tauri_open_allowed(agent_name:bool,exists:bool)->bool{!(agent_name&&!exists)}
/// A per-tab `close`: an AI-held view closes only through the AI link's own close (B3).
pub(crate) fn tab_close_allowed(f:&Facts,internal:bool)->bool{internal||f.human}
/// A tabless `close` while a tab is lent would end the AI's lease behind its back: refused.
pub(crate) fn tabless_close_allowed(any_lease_locked:bool)->bool{!any_lease_locked}
/// How a page's JavaScript dialog is handled (B1). A lent tab's confirm/prompt/leave-page question never opens a window,
/// visible or not: "visible" does not mean in front, and a window would take focus from where the person types.
/// Frame-model AI views and every human view keep CEF's dialog (unchanged in stage 0).
pub(crate) fn dialog_plan(kind:DialogKind,f:&Facts)->DialogPlan{
 if f.closing{return DialogPlan::Cef;}
 match kind{
  DialogKind::Alert=>if f.human{DialogPlan::Cef}else{DialogPlan::HoldAlert},
  DialogKind::Confirm|DialogKind::Prompt|DialogKind::BeforeUnload=>if f.lease_locked{DialogPlan::HoldForPerson}else{DialogPlan::Cef},
 }
}
/// A held question is shown (as a sheet of the tab's window) once the person holds the tab and it is shown.
pub(crate) fn present_held(f:&Facts)->bool{f.held_dialog&&f.human&&!f.lease_locked&&f.visible}
/// A channel opened for a lease (`chan_anchor`) reaches only views of that same lease; an unanchored channel is unchanged.
pub(crate) fn channel_may_attach(chan_anchor:Option<&str>,view_anchor:Option<&str>)->bool{chan_anchor.is_none_or(|a|view_anchor==Some(a))}
/// An anchored `close` closes only an `ai<n>` tab of its own lease (L3). Same rule as attach.
pub(crate) fn anchored_close_allowed(anchor:Option<&str>,view_anchor:Option<&str>)->bool{channel_may_attach(anchor,view_anchor)}
/// Whether an `Input.*` command may reach a view. Gated only where leases exist (an anchored channel, or a Workroom with a
/// lent tab): there it needs a view the AI holds. The helpdesk and the frame model (no lease) are unchanged.
pub(crate) fn input_allowed(ai_holds:bool,session_has_lease:bool,chan_anchored:bool)->bool{ai_holds||!(session_has_lease||chan_anchored)}
/// Whether a bridged command may reach its view, beyond the method allowlist and its exact shapes.
pub(crate) fn command_allowed(method:&str,ai_holds:bool,session_has_lease:bool,chan_anchored:bool)->bool{
 if method.starts_with("Input."){return input_allowed(ai_holds,session_has_lease,chan_anchored);}
 // A lease channel moves, uploads to or downloads from only a tab the AI holds.
 if chan_anchored&&matches!(method,"Page.navigate"|"DOM.setFileInputFiles"|"AgentsToZ.download"){return ai_holds;}
 true
}
/// Another view of the profile being protected, and whether it is a tab of the same Workroom.
#[derive(Clone,Copy,Debug)]
pub(crate) struct Other<'a>{pub facts:Facts<'a>,pub same_workroom:bool}
/// `protect_profile` quarantines a whole profile: refused while another live view of it is held by an AI apart from the
/// person's turn (N7): a lent tab (`lease_locked`), or an AI-held view of another Workroom sharing the profile. The frame
/// model's own AI-held tabs of the same Workroom are quarantined as before: the person's take gives them all back together.
/// `others`: the profile's views other than the one being protected.
pub(crate) fn protect_refusal(others:&[Other])->Option<&'static str>{
 others.iter().any(|o|!o.facts.closed&&!o.facts.human&&(o.facts.lease_locked||!o.same_workroom)).then_some(PROTECT_AI_IN_PROFILE)
}

#[cfg(test)]
mod tests{
 use super::*;
 fn person()->Facts<'static>{Facts{human:true,visible:true,..Default::default()}}
 fn ai()->Facts<'static>{Facts{human:false,..Default::default()}}
 fn lent(anchor:&'static str)->Facts<'static>{lock_tab(person(),Some(anchor))}
 fn agent(anchor:Option<&'static str>)->Facts<'static>{let (human,lease_locked)=new_tab_state(true,anchor.is_none(),anchor.is_some());Facts{human,lease_locked,agent_tab:true,lease_anchor:anchor,..Default::default()}}

 #[test] fn tab_lock_refuses_popup_pending_protected_closed(){
  assert_eq!(tab_lock_refusal(&person()),None);
  assert_eq!(tab_lock_refusal(&Facts{popups:true,..person()}),Some(LOCK_POPUP));
  assert_eq!(tab_lock_refusal(&Facts{secret_protected:true,..person()}),Some(LOCK_POPUP));
  assert_eq!(tab_lock_refusal(&Facts{closed:true,..person()}),Some(LOCK_CLOSING));
  assert_eq!(tab_lock_refusal(&Facts{closing:true,..person()}),Some(LOCK_CLOSING));
 }
 #[test] fn tab_lock_marks_only_that_view_and_siblings_stay_human(){
  let mut views=vec![person(),person(),person()];views[1]=lock_tab(views[1],Some("T2"));
  assert_eq!((views[1].human,views[1].lease_locked,views[1].lease_anchor),(false,true,Some("T2")));
  assert!(views[0].human&&views[2].human&&!views[0].lease_locked&&!views[2].lease_locked);
  // A lent tab is not a whole lock: the person's "+" still gets a human tab.
  assert!(!whole_locked(&views));assert_eq!(new_tab_state(false,whole_locked(&views),false),(true,false));
 }
 #[test] fn tabless_unlock_skips_lease_locked_views(){
  let views=vec![ai(),lent("T2"),ai()];let after=tabless(&views,false);
  assert!(after[0].human&&after[2].human);
  assert_eq!((after[1].human,after[1].lease_locked),(false,true),"only unlock{{tab}} ends a lease (B2)");
 }
 #[test] fn tabless_lock_skips_lease_locked_and_sets_whole_lock(){
  let views=vec![person(),lent("T2"),person()];let after=tabless(&views,true);
  assert!(!after[0].human&&!after[2].human&&!after[0].lease_locked&&!after[2].lease_locked);
  assert_eq!(after[1],views[1]);assert!(whole_locked(&after));assert!(!whole_locked(&views));
 }
 #[test] fn tab_unlock_under_whole_lock_clears_lease_but_stays_locked(){
  let views=tabless(&[person(),lent("T2")],true);assert!(whole_locked(&views));
  let back=unlock_tab(views[1],whole_locked(&views));
  assert_eq!((back.human,back.lease_locked,back.lease_anchor),(false,false,None));
  // Once the whole lock ends too, a tabless unlock now reaches it.
  assert!(tabless(&[views[0],back],false).iter().all(|f|f.human));
  assert!(unlock_tab(lent("T2"),false).human);
 }
 #[test] fn person_new_tab_is_human_unless_whole_locked(){
  assert_eq!(new_tab_state(false,false,false),(true,false));
  assert_eq!(new_tab_state(false,true,false),(false,false));
  // `lease` never applies to a person's tab.
  assert_eq!(new_tab_state(false,false,true),(true,false));
 }
 #[test] fn agent_tab_born_locked_and_lease_locked_only_with_anchor(){
  assert_eq!(new_tab_state(true,true,false),(false,false),"frame model: locked, freed by the tabless unlock");
  assert_eq!(new_tab_state(true,false,true),(false,true),"lease: locked and lent");
  let frame=agent(None);assert!(tabless(&[frame],false)[0].human);
  let leased=agent(Some("T1"));assert!(!tabless(&[leased],false)[0].human);
 }
 #[test] fn agent_open_with_anchor_requires_anchor_held_and_open(){
  let anchor=lent("T1");let human_sibling=person();
  assert_eq!(agent_open_check(Some(&anchor),&[anchor,human_sibling]),Ok(()),"a human sibling does not matter");
  assert_eq!(agent_open_check(Some(&person()),&[person()]),Err(NOT_HELD));
  // A frame-model AI view is not a lease anchor.
  assert_eq!(agent_open_check(Some(&ai()),&[ai()]),Err(NOT_HELD));
  assert_eq!(agent_open_check(Some(&Facts{closed:true,..anchor}),&[person()]),Err(VIEW_CLOSED));
  assert_eq!(agent_open_check(Some(&Facts{closing:true,..anchor}),&[person()]),Err(VIEW_CLOSED));
  assert_eq!(agent_open_check(Some(&Facts{secret_protected:true,..anchor}),&[anchor]),Err(NOT_HELD));
  assert_eq!(agent_open_check(Some(&Facts{popups:true,..anchor}),&[anchor]),Err(NOT_HELD));
 }
 #[test] fn agent_open_without_anchor_keeps_all_tabs_rule(){
  assert_eq!(agent_open_check(None,&[ai(),ai()]),Ok(()));
  assert_eq!(agent_open_check(None,&[ai(),person()]),Err(NOT_HELD));
  assert_eq!(agent_open_check(None,&[ai(),Facts{popups:true,..ai()}]),Err(NOT_HELD));
  assert_eq!(agent_open_check(None,&[]),Err(VIEW_NOT_FOUND));
  // A closed view is not live: it neither blocks nor counts.
  assert_eq!(agent_open_check(None,&[ai(),Facts{closed:true,..person()}]),Ok(()));
 }
 #[test] fn agent_open_counts_only_ai_held_agent_tabs(){
  let anchor=lent("T1");let folded=Facts{human:true,..agent(Some("T1"))};
  let mut live=vec![anchor,folded,folded,folded,folded];
  assert_eq!(agent_open_check(Some(&anchor),&live),Ok(()),"folded ai tabs are the person's (C1)");
  live.extend([agent(Some("T1"));3]);assert_eq!(agent_open_check(Some(&anchor),&live),Ok(()));
  live.push(agent(Some("T1")));assert_eq!(agent_open_check(Some(&anchor),&live),Err(TAB_LIMIT),"4 held");
  let mut sixteen=vec![anchor];sixteen.extend([person();15]);assert_eq!(agent_open_check(Some(&anchor),&sixteen),Err(TAB_LIMIT),"16 live");
  assert_eq!(agent_open_check(Some(&anchor),&sixteen[..15]),Ok(()));
 }
 #[test] fn tauri_open_refuses_new_agent_tab_but_not_existing(){
  assert!(!tauri_open_allowed(true,false));assert!(tauri_open_allowed(true,true));
  assert!(tauri_open_allowed(false,false));assert!(tauri_open_allowed(false,true));
 }
 #[test] fn tab_close_refuses_ai_held_view_unless_internal(){
  assert!(tab_close_allowed(&person(),false));
  assert!(!tab_close_allowed(&lent("T1"),false));assert!(!tab_close_allowed(&agent(Some("T1")),false));assert!(!tab_close_allowed(&ai(),false));
  assert!(tab_close_allowed(&agent(Some("T1")),true));
 }
 #[test] fn tabless_close_refused_while_any_lease_locked(){
  let views=[person(),lent("T2")];
  assert!(!tabless_close_allowed(views.iter().any(|f|f.live()&&f.lease_locked)));
  assert!(tabless_close_allowed([person(),ai()].iter().any(|f|f.live()&&f.lease_locked)));
 }
 #[test] fn dialog_plan_holds_confirm_prompt_beforeunload_on_lease_view(){
  use DialogKind::*;
  for kind in [Confirm,Prompt,BeforeUnload]{
   for visible in [true,false]{
    assert_eq!(dialog_plan(kind,&Facts{visible,..lent("T1")}),DialogPlan::HoldForPerson,"{kind:?} visible={visible}: a lent tab never opens a window");
    assert_eq!(dialog_plan(kind,&Facts{visible,closing:true,..lent("T1")}),DialogPlan::Cef,"{kind:?} closing");
    assert_eq!(dialog_plan(kind,&Facts{visible,..person()}),DialogPlan::Cef,"{kind:?} person");
    assert_eq!(dialog_plan(kind,&Facts{visible,..ai()}),DialogPlan::Cef,"{kind:?} frame model unchanged");
   }
  }
  assert_eq!(dialog_plan(Alert,&lent("T1")),DialogPlan::HoldAlert);assert_eq!(dialog_plan(Alert,&ai()),DialogPlan::HoldAlert);
  assert_eq!(dialog_plan(Alert,&person()),DialogPlan::Cef);assert_eq!(dialog_plan(Alert,&Facts{closing:true,..ai()}),DialogPlan::Cef);
 }
 #[test] fn held_dialog_presents_only_when_human_and_visible(){
  let held=Facts{held_dialog:true,..person()};assert!(present_held(&held));
  assert!(!present_held(&Facts{visible:false,..held}));assert!(!present_held(&Facts{held_dialog:false,..held}));
  assert!(!present_held(&Facts{held_dialog:true,visible:true,..lent("T1")}),"never while lent");
  assert!(!present_held(&Facts{held_dialog:true,visible:true,..ai()}));
 }
 #[test] fn protect_refused_when_another_view_of_profile_is_ai_held(){
  let same=|f:Facts<'static>|Other{facts:f,same_workroom:true};let other=|f:Facts<'static>|Other{facts:f,same_workroom:false};
  assert_eq!(protect_refusal(&[same(person()),other(person())]),None);
  assert_eq!(protect_refusal(&[same(person()),same(lent("T2"))]),Some(PROTECT_AI_IN_PROFILE),"a lent tab of this Workroom");
  assert_eq!(protect_refusal(&[other(lent("T2"))]),Some(PROTECT_AI_IN_PROFILE));
  assert_eq!(protect_refusal(&[other(ai())]),Some(PROTECT_AI_IN_PROFILE),"another Workroom's AI-held view of the profile");
  assert_eq!(protect_refusal(&[other(Facts{closed:true,..ai()}),same(Facts{closed:true,..lent("T2")})]),None,"closed views are ignored");
  assert_eq!(protect_refusal(&[]),None,"the protected view itself is not among `others`");
 }
 #[test] fn protect_frame_model_same_workroom_ai_tabs_are_quarantined_as_before(){
  // The frame model's whole lock: every tab of this Workroom is the AI's, none lent. The person's take hands them all
  // back together, so protecting (the vault fill waits for that take) cuts no AI off: as before stage 0, no refusal.
  let views=tabless(&[person(),person(),person()],true);assert!(whole_locked(&views));
  let ai1=Facts{agent_tab:true,..views[2]};assert!(!ai1.human&&!ai1.lease_locked);
  let others=[views[1],ai1].map(|facts|Other{facts,same_workroom:true});
  assert_eq!(protect_refusal(&others),None);
  // A lent tab among them still refuses (N7).
  let mut with_lease=others.to_vec();with_lease.push(Other{facts:lent("T3"),same_workroom:true});
  assert_eq!(protect_refusal(&with_lease),Some(PROTECT_AI_IN_PROFILE));
 }
 #[test] fn frame_model_hidden_ai_view_keeps_cef_dialog(){
  let views=tabless(&[person(),person()],true);let hidden=Facts{visible:false,..views[1]};
  assert!(whole_locked(&views)&&!hidden.lease_locked);
  for kind in [DialogKind::Confirm,DialogKind::Prompt,DialogKind::BeforeUnload]{assert_eq!(dialog_plan(kind,&hidden),DialogPlan::Cef,"{kind:?}");}
 }
 #[test] fn held_dialog_presented_on_frame_after_unlock_while_hidden(){
  let tab=Facts{held_dialog:true,visible:false,..lent("T1")};
  let back=unlock_tab(tab,false);assert!(back.human&&!present_held(&back),"taken back while hidden: no sheet yet");
  let shown=Facts{visible:true,..back};assert!(present_held(&shown),"the next frame shows it");
 }
 #[test] fn whole_lock_is_derived_lock_close_open_gives_human_tab(){
  let locked=tabless(&[person(),person()],true);assert!(whole_locked(&locked));
  let closed:Vec<Facts>=locked.iter().map(|f|Facts{closing:true,..*f}).collect();assert!(!whole_locked(&closed));
  let gone:Vec<Facts>=locked.iter().map(|f|Facts{closed:true,..*f}).collect();
  assert_eq!(new_tab_state(false,whole_locked(&gone),false),(true,false));
 }
 #[test] fn anchored_channel_attaches_only_its_lease_views(){
  let (anchor,own,other,frame)=(lent("T1"),agent(Some("T1")),lent("T9"),ai());
  for f in [anchor,own]{assert!(channel_may_attach(Some("T1"),f.lease_anchor));}
  for f in [other,frame,person()]{assert!(!channel_may_attach(Some("T1"),f.lease_anchor));}
  // Unanchored: unchanged.
  for f in [anchor,own,other,frame,person()]{assert!(channel_may_attach(None,f.lease_anchor));}
 }
 #[test] fn input_gate_only_in_lease_sessions_or_anchored_channels(){
  // helpdesk / frame shape: no lease anywhere → unchanged, human or not.
  assert!(input_allowed(false,false,false));assert!(input_allowed(true,false,false));
  // A lease exists in the Workroom, or the channel is a lease's: only a view the AI holds.
  for (lease,anchored) in [(true,false),(false,true),(true,true)]{
   assert!(!input_allowed(false,lease,anchored));assert!(input_allowed(true,lease,anchored));
  }
  for m in ["Input.dispatchKeyEvent","Input.insertText","Input.dispatchMouseEvent"]{
   assert!(command_allowed(m,false,false,false));assert!(!command_allowed(m,false,true,false));assert!(command_allowed(m,true,true,false));
  }
  for m in ["Page.navigate","DOM.setFileInputFiles","AgentsToZ.download"]{assert!(!command_allowed(m,false,false,true));assert!(command_allowed(m,true,false,true));}
  // An unanchored channel's navigate is unchanged even in a lease Workroom (the person's own transport).
  assert!(command_allowed("Page.navigate",false,true,false));
  assert!(command_allowed("Runtime.evaluate",false,true,true),"evaluate stays host-guarded (M10 narrowed)");
 }
 #[test] fn anchored_close_only_its_lease_ai_tabs(){
  assert!(anchored_close_allowed(Some("T1"),agent(Some("T1")).lease_anchor));
  assert!(!anchored_close_allowed(Some("T1"),agent(Some("T9")).lease_anchor));
  assert!(!anchored_close_allowed(Some("T1"),agent(None).lease_anchor));
  assert!(anchored_close_allowed(None,agent(None).lease_anchor));
 }
}
