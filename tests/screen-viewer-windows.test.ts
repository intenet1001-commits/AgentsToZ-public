import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {parseScreenViewerWindow} from '../src/screenViewerWindow';
import {MAC_KEYCODES, MODIFIERS, avcCodec, isLanguageToggle, keyInput, keyModifiers, mouseButton, pictureRect, pointerPosition, readViewerMessage, scrollInput} from '../src/screenViewerInput';

// The Windows Viewer (docs/design/windows-screen-2026-11-08/DESIGN.md 4단계): src-tauri/src/screen_viewer_windows.rs owns the
// session; these pages only show it and feed it input.
const root = join(import.meta.dir, '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const DEVICE = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

test('the two window routes are strict', () => {
  expect(parseScreenViewerWindow('?screen-viewer=home')).toEqual({kind: 'home'});
  expect(parseScreenViewerWindow(`?screen-viewer=session&device=${DEVICE}`)).toEqual({kind: 'session', deviceId: DEVICE});
  for (const bad of ['', '?screen-viewer=x', '?screen-viewer=home&x=1', `?screen-viewer=session&device=${DEVICE.toUpperCase()}`,
    `?screen-viewer=session&device=${DEVICE}&device=${DEVICE}`, '?screen-viewer=session', `?agentstoz-rooms=1&screen-viewer=home`]) {
    expect(parseScreenViewerWindow(bad)).toBeNull();
  }
  // Rust builds exactly these queries.
  const rust = read('src-tauri/src/screen_viewer_windows.rs');
  expect(rust).toContain('"index.html?screen-viewer=home"');
  expect(rust).toContain('format!("index.html?screen-viewer=session&device={device}")');
});

test('keys travel as mac keycodes: Ctrl is ⌘, Alt is ⌥, the Windows key is ⌃, 한/영 is not a key', () => {
  expect(keyInput('KeyA', true, 0)).toEqual({t: 'key', code: 0x00, down: true, modifiers: 0});
  expect(MAC_KEYCODES.KeyC).toBe(0x08);
  expect(MAC_KEYCODES.KeyV).toBe(0x09);
  expect(MAC_KEYCODES.Enter).toBe(0x24);
  expect(MAC_KEYCODES.Backspace).toBe(0x33);
  expect(MAC_KEYCODES.Delete).toBe(0x75);
  expect(MAC_KEYCODES.ControlLeft).toBe(0x37);
  expect(MAC_KEYCODES.AltLeft).toBe(0x3A);
  expect(MAC_KEYCODES.MetaLeft).toBe(0x3B);
  expect([MAC_KEYCODES.ArrowLeft, MAC_KEYCODES.ArrowRight, MAC_KEYCODES.ArrowDown, MAC_KEYCODES.ArrowUp]).toEqual([0x7B, 0x7C, 0x7D, 0x7E]);
  // Every code is in the range the Mac's input codec accepts, and none is used twice.
  const codes = Object.values(MAC_KEYCODES);
  expect(codes.every(code => Number.isInteger(code) && code >= 0 && code <= 0x7F)).toBe(true);
  expect(new Set(codes).size).toBe(codes.length);
  expect(keyModifiers({shiftKey: true, ctrlKey: true, altKey: false, metaKey: false})).toBe(MODIFIERS.shift | MODIFIERS.command);
  expect(keyModifiers({shiftKey: false, ctrlKey: false, altKey: true, metaKey: true})).toBe(MODIFIERS.option | MODIFIERS.control);
  expect(keyInput('Lang1', true, 0)).toBeNull();
  expect(isLanguageToggle('Lang1', 'HangulMode')).toBe(true);
  expect(isLanguageToggle('AltRight', 'HangulMode')).toBe(true);
  expect(isLanguageToggle('AltRight', 'Alt')).toBe(false);
  expect(keyInput('Unidentified', true, 0)).toBeNull();
});

test('the pointer lands on the letterboxed picture as 0…1, and the wheel reads as a mac wheel', () => {
  expect(pictureRect({width: 1000, height: 500}, {width: 1000, height: 1000})).toEqual({left: 250, top: 0, width: 500, height: 500});
  expect(pointerPosition({x: 500, y: 250}, {width: 1000, height: 500}, {width: 1000, height: 1000})).toEqual({x: 0.5, y: 0.5});
  expect(pointerPosition({x: 0, y: 600}, {width: 1000, height: 500}, {width: 1000, height: 1000})).toEqual({x: 0, y: 1});
  expect(pointerPosition({x: 1, y: 1}, {width: 1000, height: 500}, {width: 0, height: 0})).toBeNull();
  expect([mouseButton(0), mouseButton(2), mouseButton(1), mouseButton(3)]).toEqual([0, 1, 2, null]);
  expect(scrollInput({deltaX: 0, deltaY: 100, deltaMode: 0})).toEqual({t: 'scroll', dx: 0, dy: -100});
  expect(scrollInput({deltaX: 0, deltaY: -3, deltaMode: 1})).toEqual({t: 'scroll', dx: 0, dy: 48});
  expect(scrollInput({deltaX: 0, deltaY: 1e9, deltaMode: 0})).toEqual({t: 'scroll', dx: 0, dy: -4000});
  expect(scrollInput({deltaX: 0, deltaY: 0, deltaMode: 0})).toBeNull();
});

test('a picture message carries the decoder description, and the codec comes from the SPS', () => {
  const description = [1, 0x64, 0x00, 0x1F, 0xFF, 0xE1, 0, 4, 0x67, 0x64, 0x00, 0x1F, 1, 0, 4, 0x68, 0xEE, 0x3C, 0x80];
  const data = [0, 0, 0, 1, 0x65];
  const bytes = new Uint8Array([1, 1, 0, 0, 0, 0, 0, 0, 0, 7, 0, description.length, ...description, ...data]);
  const message = readViewerMessage(bytes);
  expect(message?.kind).toBe('video');
  if (message?.kind !== 'video') throw new Error('video');
  expect([message.keyframe, message.timestamp]).toEqual([true, 7]);
  expect([...message.description]).toEqual(description);
  expect([...message.data]).toEqual(data);
  expect(avcCodec(message.description)).toBe('avc1.64001f');
  expect(avcCodec(new Uint8Array([0, 1, 2]))).toBeNull();
  const json = readViewerMessage(new Uint8Array([2, ...new TextEncoder().encode('{"type":"ended","message":"끝"}')]));
  expect(json).toEqual({kind: 'json', value: {type: 'ended', message: '끝'}});
  expect(readViewerMessage(new Uint8Array([1, 1, 0]))).toBeNull();
  expect(readViewerMessage(new Uint8Array([9]))).toBeNull();
});

test('every session command is bound to its own window label, and the page has no way to start or aim a session', () => {
  const rust = read('src-tauri/src/screen_viewer_windows.rs');
  for (const command of ['screen_viewer_attach', 'screen_viewer_input', 'screen_viewer_control', 'screen_viewer_end']) {
    const body = rust.slice(rust.indexOf(`pub(crate) fn ${command}(`));
    expect(body.slice(0, body.indexOf('\n}\n'))).toContain('let label = session_window(&window)?;');
  }
  for (const command of ['windows_viewer_state', 'windows_viewer_refresh', 'windows_viewer_register']) {
    const body = rust.slice(rust.indexOf(`pub(crate) async fn ${command}(`));
    expect(body.slice(0, body.indexOf('\n}\n'))).toContain('home_only(&window)?;');
  }
  // The only `Session::start` is behind Windows Hello in open_for_mac, which open_viewer_for_mac calls after its checks.
  expect(rust.match(/Session::start\(/g)).toHaveLength(1);
  const open = rust.slice(rust.indexOf('pub(crate) async fn open_for_mac('));
  expect(open.indexOf('hello::require(handle, HELLO_MESSAGE)')).toBeLessThan(open.indexOf('Session::start('));
  // The page cannot ask the Mac to turn off or leave the community.
  expect(rust).not.toMatch(/TurnOff|UnenrollSelf/);
  const lib = read('src-tauri/src/lib.rs');
  for (const command of ['windows_viewer_state', 'windows_viewer_refresh', 'windows_viewer_register', 'screen_viewer_attach', 'screen_viewer_input', 'screen_viewer_control', 'screen_viewer_end']) {
    expect(lib).toContain(`        #[cfg(target_os = "windows")]\n        screen_viewer_windows::${command},`);
  }
  // Keys and signatures never reach the page.
  for (const file of ['src/ScreenViewerApp.tsx', 'src/screenViewerInput.ts']) {
    expect(read(file)).not.toMatch(/privateKey|signature|TpmKey|operationKey/i);
  }
});

test('the OPS request reads the sidecar portal.json in place, and writes start from a version-1 journal', () => {
  const rust = read('src-tauri/src/screen_viewer_windows.rs');
  const body = (signature: string, source = rust) => {
    const start = source.indexOf(signature);
    expect(start).toBeGreaterThanOrEqual(0);
    const rest = source.slice(start);
    return rest.slice(0, rest.indexOf('\n}\n'));
  };
  // portal.json is the bundled sidecar's (APP_DATA_DIR = crate::legacy_app_data_dir), never the bundle-id folder's or a copy.
  const ops = body('pub(crate) async fn windows_viewer_request_ops(');
  expect(ops).toContain('crate::legacy_app_data_dir()');
  expect(ops).toContain('.join("portal.json")');
  expect(ops).not.toMatch(/\.app_data_dir\(\)/);
  expect(rust).not.toMatch(/fs::(copy|write|rename)\([^)]*portal/);
  const lib = read('src-tauri/src/lib.rs');
  expect(lib).toContain('.env("APP_DATA_DIR", &app_data_dir)');
  expect(body('fn legacy_app_data_dir(', lib)).toContain('windows_app_data_dir(std::env::var_os("APPDATA"), std::env::var_os("USERPROFILE"))');
  // The sidecar's real portal.json carries the synced portal items and outgrows the old 32 KB read; only `deviceId` is
  // taken, as the sidecar's identity reads it (no identity-record fallback the sidecar would not see).
  expect(ops).toContain('enrollment::portal_agent_device_id(portal)');
  expect(ops).not.toMatch(/32_76[89]/);
  const enrollment = read('src-tauri/screen-community/src/enrollment.rs');
  expect(enrollment).toContain('pub const PORTAL_MAX_BYTES: u64 = 8 * 1024 * 1024;');
  const reader = body('pub fn portal_agent_device_id(', enrollment);
  expect(reader).toContain('id(&portal["deviceId"])');
  expect(reader).not.toContain('portal-device-identity');
  // The Viewer's own journal stays where 2호's existing one is.
  expect(body('fn state_path(')).toContain('app.path().app_data_dir().map_err(|e| e.to_string())?.join("screen-viewer").join("enrollment.json")');
  // Both writes go through the one-way, backed-up version-1 upgrade; activation never writes an older journal.
  for (const command of ['windows_viewer_register', 'windows_viewer_request_ops']) {
    expect(body(`pub(crate) async fn ${command}(`)).toContain('let mut state = load_for_write(&app, &authority)?;');
  }
  const activate = body('pub(crate) async fn windows_viewer_activate_ops(');
  expect(activate).toContain('let (mut state, may_save) = load_for_viewing(&app, &authority)?;');
  expect(activate).toContain('if may_save { save(&app, s) } else { Ok(()) }');
  const write = body('fn load_for_write(');
  expect(write).toContain('enrollment::upgrade_legacy(');
  expect(write).toContain('community::journal_file::replace_with_backup(&state_path(app)?, &original, journal.version(), &next)');
  expect(write).not.toContain('open_or_create');
  expect(write.indexOf('upgrade_legacy(')).toBeLessThan(write.indexOf('replace_with_backup('));
});

test('opening or refreshing the Viewer reads the current local OPS activation', () => {
  const rust = read('src-tauri/src/screen_viewer_windows.rs');
  const body = (signature: string) => {
    const start = rust.indexOf(signature);
    expect(start).toBeGreaterThanOrEqual(0);
    const rest = rust.slice(start);
    return rest.slice(0, rest.indexOf('\n}\n'));
  };
  const view = body('fn state_view_with_local_ops(');
  expect(view).toContain('view["opsStatus"] == "registered"');
  expect(view).toContain('has_local_ops_activation(state)');
  expect(view).toContain('view["opsActivated"] = json!(true)');
  const local = body('fn has_local_ops_activation(');
  expect(local).toContain('local_ops_context()');
  expect(local).toContain('validates_active_ops(&value, state)');
  expect(body('pub(crate) async fn windows_viewer_state(')).toContain('state_view_with_local_ops(&state, None, None)');
  expect(body('pub(crate) async fn windows_viewer_refresh('))
    .toContain('Ok(progress) => Ok(state_view_with_local_ops(&state, Some(&progress), None))');
  const activate = body('pub(crate) async fn windows_viewer_activate_ops(');
  expect(activate.indexOf('hello::require(')).toBeLessThan(activate.indexOf('install_local_ops_grant('));
});

test('the windows reuse the appearance tokens', () => {
  const css = read('src/ScreenViewerApp.css');
  expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
  expect(read('src/main.tsx')).toContain("const screenViewer=parseScreenViewerWindow(window.location.search);");
});
