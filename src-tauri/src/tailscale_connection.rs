use serde::Serialize;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
enum ConnectionState {
    Connected,
    Disconnected,
    NotInstalled,
    Unavailable,
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    Unsupported,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConnectionStatus {
    state: ConnectionState,
    #[serde(skip_serializing_if = "Option::is_none")]
    online_peers: Option<usize>,
}

impl ConnectionStatus {
    fn only(state: ConnectionState) -> Self {
        Self { state, online_peers: None }
    }

    pub(crate) fn unavailable() -> Self {
        Self::only(ConnectionState::Unavailable)
    }
}

#[cfg(any(target_os = "macos", target_os = "windows", test))]
fn summarize_status(output: &[u8]) -> ConnectionStatus {
    let Ok(status) = serde_json::from_slice::<serde_json::Value>(output) else {
        return ConnectionStatus::unavailable();
    };
    let local_online = status.pointer("/Self/Online").and_then(serde_json::Value::as_bool);
    match status.get("BackendState").and_then(serde_json::Value::as_str) {
        Some("Running") if local_online == Some(true) => {
            let online_peers = status.get("Peer")
                .and_then(serde_json::Value::as_object)
                .map_or(0, |peers| peers.values().filter(|peer| peer.get("Online").and_then(serde_json::Value::as_bool) == Some(true)).count());
            ConnectionStatus { state: ConnectionState::Connected, online_peers: Some(online_peers) }
        }
        Some("Running") if local_online == Some(false) =>
            ConnectionStatus::only(ConnectionState::Disconnected),
        Some("NoState" | "Stopped" | "NeedsLogin" | "NeedsMachineAuth") =>
            ConnectionStatus::only(ConnectionState::Disconnected),
        _ => ConnectionStatus::unavailable(),
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
const MAX_OUTPUT: u64 = 512 * 1024;

#[cfg(target_os = "macos")]
fn executable() -> Option<std::path::PathBuf> {
    [
        "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
        "/opt/homebrew/bin/tailscale",
        "/usr/local/bin/tailscale",
    ].into_iter().map(std::path::PathBuf::from).find(|path| path.is_file())
}

#[cfg(target_os = "windows")]
fn executable() -> Option<std::path::PathBuf> {
    ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(std::path::PathBuf::from)
        .filter(|path| path.is_absolute())
        .map(|path| path.join(r"Tailscale\tailscale.exe"))
        .find(|path| path.is_file())
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn probe(executable: &std::path::Path) -> Option<Vec<u8>> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    let mut command = Command::new(executable);
    command.args(["status", "--json", "--peers=true"])
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = command.spawn().ok()?;
    let stdout = child.stdout.take().expect("status stdout is piped");
    let output = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        stdout.take(MAX_OUTPUT + 1).read_to_end(&mut bytes).ok()?;
        (bytes.len() as u64 <= MAX_OUTPUT).then_some(bytes)
    });
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        match child.try_wait() {
            Ok(Some(_)) if output.is_finished() => return output.join().ok().flatten(),
            Err(_) => break,
            _ => std::thread::sleep(Duration::from_millis(20)),
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    None
}

pub(crate) fn read() -> ConnectionStatus {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        static IN_FLIGHT: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let Ok(_scan) = IN_FLIGHT.try_lock() else { return ConnectionStatus::unavailable(); };
        let Some(executable) = executable() else { return ConnectionStatus::only(ConnectionState::NotInstalled); };
        return probe(&executable).as_deref().map(summarize_status).unwrap_or_else(ConnectionStatus::unavailable);
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    ConnectionStatus::only(ConnectionState::Unsupported)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_only_local_state_and_the_count_of_online_peers() {
        let status = summarize_status(br#"{"BackendState":"Running","Self":{"Online":true,"HostName":"my-private-mac"},"Peer":{"secret-device":{"Online":true},"a-second-device":{"Online":false}}}"#);
        assert_eq!(serde_json::to_value(status).unwrap(), serde_json::json!({"state":"connected","onlinePeers":1}));
    }

    #[test]
    fn distinguishes_sign_in_and_offline_from_an_unknown_response() {
        for bytes in [
            br#"{"BackendState":"NeedsLogin"}"#.as_slice(),
            br#"{"BackendState":"Running","Self":{"Online":false}}"#.as_slice(),
        ] {
            assert_eq!(summarize_status(bytes).state, ConnectionState::Disconnected);
        }
        assert_eq!(summarize_status(br#"{"BackendState":"Running"}"#).state, ConnectionState::Unavailable);
        assert_eq!(summarize_status(b"unexpected output").state, ConnectionState::Unavailable);
    }
}
