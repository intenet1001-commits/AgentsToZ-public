# AgentsToZ Browser SDK 0.1.0

The AgentsToZ browser (Chromium, CEF 156.0.31) inside your own Tauri 2 window. Your app ships its own copy of the engine
and works without AgentsToZ installed. Example app: `examples/browser-sdk-demo`.

| Part | What it is |
|---|---|
| `tauri-plugin-agentstoz-browser` (Rust, `native/`) | Starts Chromium, answers the `action` command for your app's own windows. Feature `embedded` turns the engine on; without it every call reports unavailable. |
| `@agentstoz/browser-sdk` (TS, this folder) | `BrowserView` (open, place, navigate, tabs), `attachBrowserFrame` (keeps a tab over an element), `normalizeAddress`. |
| `@agentstoz/browser-sdk/stage` | Puts the Chromium framework and the five helper apps into your built `.app` and signs them. |

Requirements: **Apple Silicon macOS 13+** only (Windows/Intel builds compile but report unavailable), Tauri 2.9+, CEF
156.0.31 (`CEF_PATH/156.0.31/cef_macos_aarch64`), about 250 MB added to the app.

## Use

```rust
// src-tauri/src/main.rs
let app = tauri::Builder::default()
    .plugin(tauri_plugin_agentstoz_browser::init(tauri_plugin_agentstoz_browser::Config::default()))
    .build(tauri::generate_context!())?;
let code = app.run_return(|_, _| {});
tauri_plugin_agentstoz_browser::shutdown(); // after the loop, before exit
std::process::exit(code);
```

Capability: add `"agentstoz-browser:default"` to the window's permissions. `Config.windows` limits which windows may host a
browser; `Config.dev_origins` admits your dev server (e.g. `http://localhost:1420`). Pages loaded from the web are refused.

```ts
import {BrowserView, attachBrowserFrame} from '@agentstoz/browser-sdk';
const browser = new BrowserView({view: 'my-browser-main', profile: 'my-profile'});
if (await browser.available()) {
  await browser.open();
  const stop = attachBrowserFrame(browser, document.getElementById('page')!);
  await browser.navigate('example.com');
}
```

Build: `tauri build`, then
`bunx agentstoz-browser-stage --app <My.app> --cef $CEF_PATH --helper <target>/release/agentstoz-browser-helper --sign "Developer ID Application: …"`,
then notarize the app as usual. Build the helper with
`cargo build --release --manifest-path native/workroom-browser/Cargo.toml --bin agentstoz-browser-helper`.
Staging after `tauri build` changes the bundle, so sign with `--sign` (it re-signs the app last, keeping its entitlements).

## What the browser will and won't do

Fixed in the engine, not configurable: only http(s) and about:blank load; popups need the person's gesture (≤3);
file choosers and downloads use native dialogs only; back/forward never resubmit a form; 4 browsers × 6 tabs per app; one
profile folder per `profile` under the app data folder (`agentstoz-browser/`, mode 0700), never the person's Chrome profile.
Not offered to apps: AI control (the AgentsToZ grant flow), DevTools, cookies, running scripts, credential fill.

## Distribution

- Licence notices: staging copies Chromium's `CREDITS.html` to `Contents/Resources/Chromium-CREDITS.html`; ship it.
  CEF itself is BSD-licensed.
- Hardened runtime: the base, Renderer and GPU helpers are signed with `com.apple.security.cs.allow-jit` (without it every
  page renderer crashes). Nothing else needs extra entitlements.
- This SDK is private to CS & Company until a licence for outside use is chosen.
