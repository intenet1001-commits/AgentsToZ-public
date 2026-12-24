use tauri::Manager;

pub(crate) const HELPDESK_TOOL_SETUP_PATH: &str = "/api/agent-runtime/helpdesk-tool-setup";
pub(crate) const HELPDESK_TOOL_SETUP_WINDOW: &str = "helpdesk-tool-setup";

#[tauri::command]
pub(crate) async fn open_helpdesk_tool_setup(app: tauri::AppHandle, window: tauri::Window) -> Result<(), String> {
    if window.label() != "main" {
        return Err("기본 앱 창에서 보안 입력창을 여세요.".into());
    }
    if let Some(existing) = app.get_webview_window(HELPDESK_TOOL_SETUP_WINDOW) {
        existing.show().map_err(|error| error.to_string())?;
        return existing.set_focus().map_err(|error| error.to_string());
    }
    tauri::WebviewWindowBuilder::new(
        &app,
        HELPDESK_TOOL_SETUP_WINDOW,
        tauri::WebviewUrl::App("index.html?helpdesk-tool-setup=1".into()),
    )
    .title("아젠투지 · Gemini Live API 키")
    .inner_size(484.0, 320.0)
    .min_inner_size(360.0, 260.0)
    .center()
    .content_protected(true)
    .closable(false)
    .focused(true)
    .build()
    .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub(crate) fn close_helpdesk_tool_setup(window: tauri::Window) -> Result<(), String> {
    if window.label() != HELPDESK_TOOL_SETUP_WINDOW {
        return Err("보안 입력창에서 닫으세요.".into());
    }
    window.close().map_err(|error| error.to_string())
}

pub(crate) fn helpdesk_tool_setup_operation_allowed(label: &str, operation: Option<&str>) -> bool {
    match label {
        HELPDESK_TOOL_SETUP_WINDOW => matches!(operation, Some("prompt" | "save" | "dismiss")),
        "main" => matches!(operation, Some("pending" | "start" | "mail-connected" | "mail-cancel" | "mail-status" | "github-claim" | "github-opened" | "github-unconfirmed")),
        _ => false,
    }
}
