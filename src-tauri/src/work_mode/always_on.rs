//! The remembered 연중무휴 choice: one small file in app data, written only when the person starts or ends it.
//! Holds no times, paths or account data — just which parts of the mode to bring back.
use std::path::PathBuf;

pub(super) const FILE_NAME: &str = "work-mode-always-on.json";
const VERSION: u64 = 1;
/** Far above the real ~60 bytes; anything larger is not ours and is ignored. */
const MAX_BYTES: u64 = 4096;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Choice {
    pub keep_display_on: bool, pub closed_lid: bool,
    /** The login-item step of starting 연중무휴 (login_item.rs) already ran for this choice. Missing in a file written
     *  before that step existed, so the next start does it once instead of leaving such a Mac without it. */
    pub login_item: bool,
}

pub(super) struct File { path: PathBuf }

impl File {
    pub fn new(path: PathBuf) -> Self { Self { path } }
    /** A missing, oversized or unreadable file means nothing is remembered; it never turns the mode on by guesswork. */
    pub fn read(&self) -> Option<Choice> {
        if std::fs::metadata(&self.path).ok()?.len() > MAX_BYTES { return None; }
        let value: serde_json::Value = serde_json::from_slice(&std::fs::read(&self.path).ok()?).ok()?;
        if value.get("version")?.as_u64()? != VERSION { return None; }
        Some(Choice { keep_display_on: value.get("keepDisplayOn")?.as_bool()?, closed_lid: value.get("closedLid")?.as_bool()?,
            login_item: value.get("loginItem").and_then(|v| v.as_bool()).unwrap_or(false) })
    }
    /** `None` forgets. Written through a temporary file and a rename so a crash never leaves half a choice. */
    pub fn write(&self, choice: Option<Choice>) -> Result<(), String> {
        let Some(choice) = choice else {
            return match std::fs::remove_file(&self.path) {
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.to_string()),
                _ => Ok(()),
            };
        };
        if let Some(parent) = self.path.parent() { std::fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
        let body = serde_json::json!({ "version": VERSION, "keepDisplayOn": choice.keep_display_on, "closedLid": choice.closed_lid, "loginItem": choice.login_item });
        let temporary = self.path.with_extension("json.tmp");
        std::fs::write(&temporary, body.to_string()).map_err(|e| e.to_string())?;
        std::fs::rename(&temporary, &self.path).map_err(|e| { let _ = std::fs::remove_file(&temporary); e.to_string() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn file(name: &str) -> File {
        let dir = std::env::temp_dir().join(format!("agentstoz-always-on-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir); File::new(dir.join(FILE_NAME))
    }
    #[test]
    fn remembers_forgets_and_ignores_what_it_did_not_write() {
        let store = file("round-trip");
        assert_eq!(store.read(), None);
        store.write(Some(Choice { keep_display_on: true, closed_lid: false, login_item: true })).unwrap();
        assert_eq!(store.read(), Some(Choice { keep_display_on: true, closed_lid: false, login_item: true }));
        // A choice saved before the login-item step existed still comes back, marked as not having had it.
        std::fs::write(&store.path, "{\"version\":1,\"keepDisplayOn\":false,\"closedLid\":true}").unwrap();
        assert_eq!(store.read(), Some(Choice { keep_display_on: false, closed_lid: true, login_item: false }));
        store.write(None).unwrap(); assert_eq!(store.read(), None);
        store.write(None).unwrap();
        for body in ["{", "{\"version\":2,\"keepDisplayOn\":true,\"closedLid\":true}", "{\"version\":1,\"keepDisplayOn\":\"yes\",\"closedLid\":false}", "[]"] {
            std::fs::write(&store.path, body).unwrap(); assert_eq!(store.read(), None, "{body}");
        }
        std::fs::write(&store.path, vec![b' '; 5000]).unwrap(); assert_eq!(store.read(), None);
        let _ = std::fs::remove_dir_all(store.path.parent().unwrap());
    }
}
