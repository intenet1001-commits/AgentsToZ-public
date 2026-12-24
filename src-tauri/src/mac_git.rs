//! macOS ships /usr/bin/git as a stub. Without Apple's developer tools every run of it opens 「명령어 라인 개발자 도구를
//! 설치하시겠습니까?」 with no explanation, so the app asks `xcode-select -p` first (a real binary that never opens the
//! window). The Rust twin of src/macDeveloperToolsGuard.ts: same order, same message.

#[cfg(any(target_os = "macos", test))]
const REAL_GITS: [&str; 2] = ["/opt/homebrew/bin/git", "/usr/local/bin/git"];
#[cfg(any(target_os = "macos", test))]
pub(crate) const TOOLS_MISSING: &str =
    "Apple 개발자 도구가 아직 없어 이 기능을 건너뛰었어요. 헬프데스크 › 프로그램에서 「Git」을 설치하면 쓸 수 있어요.";

#[cfg(target_os = "macos")]
fn developer_tools_present() -> bool {
    use std::sync::atomic::{AtomicBool, Ordering};
    // Only a yes is remembered, so tools installed from the Helpdesk work without reopening the app.
    static PRESENT: AtomicBool = AtomicBool::new(false);
    if PRESENT.load(Ordering::Relaxed) {
        return true;
    }
    let present = std::process::Command::new("/usr/bin/xcode-select")
        .arg("-p")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false);
    if present {
        PRESENT.store(true, Ordering::Relaxed);
    }
    present
}

/// `found` is what the caller would have run: a bare name or the path a lookup returned.
#[cfg(any(target_os = "macos", test))]
fn choose(found: String, tools: impl FnOnce() -> bool, exists: impl Fn(&str) -> bool) -> Result<String, String> {
    if (found != "git" && found != "/usr/bin/git") || tools() {
        return Ok(found);
    }
    REAL_GITS
        .iter()
        .find(|path| exists(path))
        .map(|path| path.to_string())
        .ok_or_else(|| TOOLS_MISSING.to_string())
}

/// The git to run, or a plain message when this Mac has none that runs without the installer window.
pub(crate) fn runnable(found: String) -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        choose(found, developer_tools_present, |path| std::path::Path::new(path).is_file())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(found)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_stub_never_runs_without_the_developer_tools() {
        let none = |_: &str| false;
        for found in ["git", "/usr/bin/git"] {
            assert_eq!(choose(found.into(), || true, none), Ok(found.to_string()));
            assert_eq!(choose(found.into(), || false, none), Err(TOOLS_MISSING.to_string()));
            assert_eq!(
                choose(found.into(), || false, |path| path == "/usr/local/bin/git"),
                Ok("/usr/local/bin/git".to_string())
            );
        }
        // A git that is not the stub is used as it is, without asking.
        assert_eq!(
            choose("/opt/homebrew/bin/git".into(), || unreachable!(), none),
            Ok("/opt/homebrew/bin/git".to_string())
        );
    }

    #[test]
    fn the_message_is_the_one_the_local_api_shows() {
        let twin = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/macDeveloperToolsGuard.ts")).unwrap();
        assert!(twin.contains(TOOLS_MISSING));
        for path in REAL_GITS {
            assert!(twin.contains(path));
        }
    }

    #[test]
    fn no_app_command_runs_a_git_that_was_not_checked() {
        let source = include_str!("lib.rs");
        let app = &source[..source.find("    fn git_ok(").expect("the test helper that runs git itself")];
        assert_eq!(app.matches("Command::new(\"git\")").count(), 0);
        for line in app.lines().filter(|line| line.contains("resolve_bin(\"git\")")) {
            assert!(line.contains("mac_git::runnable("), "{line}");
        }
    }
}
