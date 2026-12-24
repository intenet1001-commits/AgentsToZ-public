const HUB: &str = "agentstoz-browser-hub";

fn hex_token(value: &str) -> bool {
    value.len() == 32 && value.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub fn personal_space_profile(session: &str) -> Option<&str> {
    let (hub, scope) = session.split_once("--")?;
    let (profile, space) = scope.split_once("--")?;
    if hub != HUB || !hex_token(space) {
        return None;
    }
    valid_personal_profile(profile).then_some(profile)
}

pub fn valid_personal_profile(profile: &str) -> bool {
    let linked = profile.strip_prefix("chrome-linked-").is_some_and(|key| {
        key == "default"
            || ((1..=9).contains(&key.len()) && !key.starts_with('0') && key.bytes().all(|byte| byte.is_ascii_digit()))
    });
    profile == HUB || linked || profile.strip_prefix("hub-profile-").is_some_and(hex_token)
}
