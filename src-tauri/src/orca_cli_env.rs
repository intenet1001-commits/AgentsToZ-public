use std::process::Command;

/// Electron and agent credentials must not leak into Orca's CLI/runtime process.
/// Windows runtime discovery also needs the standard app-data and system paths.
pub fn configure(command: &mut Command, windows_path: &str) {
    command.env_clear();
    #[cfg(target_os = "windows")]
    {
        for key in [
            "APPDATA",
            "LOCALAPPDATA",
            "USERPROFILE",
            "USERNAME",
            "COMPUTERNAME",
            "SYSTEMROOT",
            "SYSTEMDRIVE",
            "COMSPEC",
            "PATHEXT",
            "TEMP",
            "TMP",
        ] {
            if let Some(value) = std::env::var_os(key) {
                command.env(key, value);
            }
        }
        command.env("PATH", windows_path);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = windows_path;
        let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
        let user = std::env::var("USER").unwrap_or_default();
        let logname = std::env::var("LOGNAME").unwrap_or_else(|_| user.clone());
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
        let tmpdir = std::env::var("TMPDIR").unwrap_or_else(|_| "/tmp".into());
        let lang = std::env::var("LANG").unwrap_or_else(|_| "en_US.UTF-8".into());
        command
            .env("HOME", home)
            .env("USER", user)
            .env("LOGNAME", logname)
            .env("SHELL", shell)
            .env("TMPDIR", tmpdir)
            .env("LANG", lang)
            .env(
                "PATH",
                "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
            );
    }
}

/// Orca can start cmd.exe or PowerShell on Windows; do not infer a WSL shell
/// from whether a terminal is floating. An encoded PowerShell command is safe
/// to invoke from either Windows shell without reinterpreting project paths.
#[cfg(any(target_os = "windows", test))]
pub fn windows_path(path: &str) -> String {
    if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{}", rest)
    } else {
        path.strip_prefix(r"\\?\").unwrap_or(path).to_string()
    }
}

#[cfg(any(target_os = "windows", test))]
pub fn powershell_literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

#[cfg(any(target_os = "windows", test))]
fn powershell_encoded(script: &str) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let bytes: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let mut result = String::new();
    for chunk in bytes.chunks(3) {
        let a = chunk[0] as usize;
        let b = chunk.get(1).copied().unwrap_or(0) as usize;
        let c = chunk.get(2).copied().unwrap_or(0) as usize;
        result.push(ALPHABET[a >> 2] as char);
        result.push(ALPHABET[((a & 3) << 4) | (b >> 4)] as char);
        result.push(if chunk.len() > 1 {
            ALPHABET[((b & 15) << 2) | (c >> 6)] as char
        } else {
            '='
        });
        result.push(if chunk.len() > 2 {
            ALPHABET[c & 63] as char
        } else {
            '='
        });
    }
    result
}

#[cfg(any(target_os = "windows", test))]
pub fn windows_terminal_command(cwd: &str, command: Option<&str>) -> String {
    let mut script = format!(
        "$ErrorActionPreference='Stop'; Set-Location -LiteralPath {}",
        powershell_literal(&windows_path(cwd))
    );
    if let Some(command) = command {
        script.push_str("; ");
        script.push_str(command);
    }
    format!(
        "powershell.exe -NoLogo -NoProfile -EncodedCommand {}",
        powershell_encoded(&script)
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::ffi::OsString;

    fn environment(command: &Command) -> BTreeMap<OsString, OsString> {
        command
            .get_envs()
            .filter_map(|(key, value)| value.map(|value| (key.to_owned(), value.to_owned())))
            .collect()
    }

    #[test]
    fn drops_electron_and_agent_credentials() {
        let mut command = Command::new("orca");
        for key in [
            "ELECTRON_RUN_AS_NODE",
            "NODE_OPTIONS",
            "ANTHROPIC_API_KEY",
            "OPENAI_API_KEY",
            "PORTMGR_PRIVATE_TEST",
        ] {
            command.env(key, "must-not-reach-orca");
        }
        configure(&mut command, r"C:\Windows\System32;C:\Tools");
        let env = environment(&command);
        for key in [
            "ELECTRON_RUN_AS_NODE",
            "NODE_OPTIONS",
            "ANTHROPIC_API_KEY",
            "OPENAI_API_KEY",
            "PORTMGR_PRIVATE_TEST",
        ] {
            assert!(
                !env.contains_key(&OsString::from(key)),
                "unexpected inherited key: {key}"
            );
        }
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn retains_windows_runtime_paths_and_native_search_path() {
        let path = r"C:\Windows\System32;C:\Tools With Spaces";
        let mut command = Command::new("orca");
        configure(&mut command, path);
        let env = environment(&command);
        for key in [
            "APPDATA",
            "LOCALAPPDATA",
            "USERPROFILE",
            "SYSTEMROOT",
            "TEMP",
        ] {
            let expected = std::env::var_os(key).expect("standard Windows environment is required");
            assert_eq!(
                env.get(&OsString::from(key)),
                Some(&expected),
                "missing runtime key: {key}"
            );
        }
        assert_eq!(
            env.get(&OsString::from("PATH")),
            Some(&OsString::from(path))
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn native_child_can_resolve_appdata() {
        let system_root = std::env::var_os("SYSTEMROOT").unwrap();
        let mut command = Command::new(
            std::path::Path::new(&system_root)
                .join("System32")
                .join("cmd.exe"),
        );
        command.args(["/d", "/c", "echo %APPDATA%"]);
        configure(&mut command, &std::env::var("PATH").unwrap_or_default());
        let output = command.output().expect("start native child");
        assert!(
            output.status.success(),
            "native child failed: {:?}; stderr={}",
            output.status,
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(
            String::from_utf8_lossy(&output.stdout).trim(),
            std::env::var("APPDATA").unwrap()
        );
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn keeps_the_existing_unix_runtime_allowlist() {
        let mut command = Command::new("orca");
        configure(&mut command, "unused-windows-path");
        let env = environment(&command);
        assert_eq!(env.len(), 7);
        assert_eq!(
            env.get(&OsString::from("PATH")),
            Some(&OsString::from(
                "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
            ))
        );
        assert!(!env.contains_key(&OsString::from("APPDATA")));
    }
    #[test]
    fn normalizes_windows_verbatim_drive_and_unc_paths() {
        assert_eq!(windows_path(r"\\?\D:\한글 project"), r"D:\한글 project");
        assert_eq!(
            windows_path(r"\\?\UNC\server\share\project"),
            r"\\server\share\project"
        );
        assert_eq!(windows_path(r"D:\project"), r"D:\project");
        assert_eq!(
            powershell_literal("O'Brien $value & x"),
            "'O''Brien $value & x'"
        );
    }

    #[test]
    fn powershell_encoding_is_utf16le_with_correct_padding() {
        assert_eq!(powershell_encoded(""), "");
        assert_eq!(powershell_encoded("H"), "SAA=");
        assert_eq!(powershell_encoded("Hi"), "SABpAA==");
        assert_eq!(powershell_encoded("Hi!"), "SABpACEA");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn terminal_command_runs_from_cmd_and_powershell_with_literal_unicode_paths() {
        let path = std::env::temp_dir().join(format!(
            "Orca 한글 & O'Brien $literal {}",
            std::process::id()
        ));
        std::fs::create_dir(&path).unwrap();
        let cwd = path.to_str().unwrap();
        let command = windows_terminal_command(
            &format!(r"\\?\{}", cwd),
            Some("Write-Output 'ORCA_SHELL_READY'; (Get-Location).Path"),
        );
        for shell in ["cmd.exe", "powershell.exe"] {
            let mut child = Command::new(shell);
            if shell == "cmd.exe" {
                child.args(["/d", "/s", "/c", &command]);
            } else {
                child.args(["-NoLogo", "-NoProfile", "-Command", &command]);
            }
            let output = child.output().unwrap();
            assert!(
                output.status.success(),
                "{shell}: {}",
                String::from_utf8_lossy(&output.stderr)
            );
            let stdout = String::from_utf8_lossy(&output.stdout);
            assert!(stdout.contains("ORCA_SHELL_READY"), "{shell}: {stdout}");
            // Console code pages differ; the child must at least retain the literal
            // apostrophe, ampersand and dollar rather than executing/interpolating them.
            assert!(stdout.contains("O'Brien $literal"), "{shell}: {stdout}");
        }
        std::fs::remove_dir(&path).unwrap();
    }
}
