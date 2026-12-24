// A minimal app that is not AgentsToZ: one window, an address bar and the embedded browser below it.
fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_agentstoz_browser::init(tauri_plugin_agentstoz_browser::Config::default()))
        .build(tauri::generate_context!())
        .expect("demo app");
    let code = app.run_return(|_, _| {});
    tauri_plugin_agentstoz_browser::shutdown();
    std::process::exit(code);
}
