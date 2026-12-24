const COMMANDS: &[&str] = &["action"];
fn main() { tauri_plugin::Builder::new(COMMANDS).build(); }
