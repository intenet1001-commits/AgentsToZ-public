//! The code a credential step answers when the embedded browser refuses to protect a profile (`protect_profile`).
//! `ai-in-profile` (an AI holds another view of that profile, 「탭 빌려주기」 N7) stays apart from `human-turn`, so the
//! person can be told which AI tab to take back instead of "click the field again". Every other refusal is `human-turn`.
pub(crate) const AI_IN_PROFILE:&str="ai-in-profile";
pub(crate) fn protect_error_code(error:&str)->&'static str{if error==AI_IN_PROFILE{AI_IN_PROFILE}else{"human-turn"}}
#[cfg(test)]
mod tests{
 use super::*;
 #[test] fn ai_in_profile_stays_apart_from_human_turn(){
  assert_eq!(protect_error_code("ai-in-profile"),"ai-in-profile");
  for other in ["Close login popups before protecting this browser.","Browser unavailable.","Browser profile is still preparing.","","ai-in-profile ","AI-IN-PROFILE"]{
   assert_eq!(protect_error_code(other),"human-turn","{other}");
  }
 }
}
