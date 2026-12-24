// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(target_os = "windows")]
    if std::env::args_os().nth(1).as_deref()
        == Some(std::ffi::OsStr::new("--agentstoz-workroom-pty-broker"))
    {
        if std::env::args_os().len() != 2 || app_lib::run_workroom_broker().is_err() {
            std::process::exit(1);
        }
        return;
    }
    #[cfg(target_os = "windows")]
    if std::env::args_os().nth(1).as_deref()
        == Some(std::ffi::OsStr::new("--agentstoz-workroom-task"))
    {
        let mut args = std::env::args_os().skip(2);
        let nonce = args.next().and_then(|value| value.into_string().ok());
        let pid = args.next().and_then(|value| value.to_str()?.parse().ok());
        let result = match (nonce, pid, args.next()) {
            (Some(nonce), Some(pid), None) => app_lib::run_workroom_task(&nonce, pid),
            _ => Err(std::io::ErrorKind::InvalidInput.into()),
        };
        if result.is_err() {
            std::process::exit(1);
        }
        return;
    }
    app_lib::run();
}
