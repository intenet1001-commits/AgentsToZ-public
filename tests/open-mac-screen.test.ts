import {expect, test} from 'bun:test';
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {OPEN_MAC_SCREEN_COPY, OPEN_MAC_SCREEN_WINDOWS, openMacScreenLine, openMacScreenOffer} from '../src/OpenMacScreenButton';

// 「화면 보기」 on a community Mac (2026-11-08, Revision 7 of docs/design/community-desktop-trust-2026-11-03.md): the person
// asked that a Mac registered with the phone's QR open another Mac's screen with one button, several at once.
const root = join(import.meta.dir, '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');
function sources(dir: string): string[] {
  return readdirSync(join(root, dir)).flatMap(name => {
    // Forward slashes on every OS, so the expected names read the same on Windows.
    const path = `${dir}/${name}`;
    if (statSync(join(root, path)).isDirectory()) return name === 'node_modules' ? [] : sources(path);
    return /\.(ts|tsx|mjs|js)$/.test(name) ? [path] : [];
  });
}

test('a Mac gets the button, a Windows PC says it is not ready, an unknown OS says why, Linux shows nothing', () => {
  expect(openMacScreenOffer('darwin', true, 'main')).toBe('mac');
  expect(openMacScreenOffer('darwin', true, 'agentstoz-rooms')).toBe('mac');
  expect(openMacScreenOffer('win32', true, 'main')).toBe('windows');
  // 2026-11-09: 「OS 확인 전」 got neither a button nor a word.
  for (const platform of [null, undefined] as const) {
    expect(openMacScreenOffer(platform, true, 'main')).toBe('unknown');
    expect(openMacScreenOffer(platform, true, 'agentstoz-rooms')).toBe('unknown');
    expect(openMacScreenOffer(platform, false, 'main')).toBeNull();
    expect(openMacScreenOffer(platform, true, 'workroom-1')).toBeNull();
  }
  expect(openMacScreenOffer('linux', true, 'main')).toBeNull();
  // Not in a browser or the phone portal, and not in a window Rust refuses.
  expect(openMacScreenOffer('darwin', false, 'main')).toBeNull();
  for (const label of ['workroom-1', 'voice-dock', 'agentstoz-bots', 'agentstoz-threads', '']) expect(openMacScreenOffer('darwin', true, label)).toBeNull();
  expect(OPEN_MAC_SCREEN_WINDOWS).toEqual(['main', 'agentstoz-rooms']);
  expect(OPEN_MAC_SCREEN_COPY.windows).toBe('Windows 화면 보기는 준비 중');
  expect(OPEN_MAC_SCREEN_COPY.button).toBe('화면 보기');
  expect(OPEN_MAC_SCREEN_COPY.opened('1호')).toContain('‘1호’');
  expect(OPEN_MAC_SCREEN_COPY.opened('1호')).toContain('Viewer 창에서 확인하세요');
});

// 2026-11-10: the Windows Viewer exists (src-tauri/src/screen_viewer_windows.rs), so a Windows PC offers the same button
// for a Mac and the 「준비 중」 line is gone. Rust picks the platform path behind the same command.
test('on a Windows PC a Mac gets the same button, opened by this app\'s own Viewer window', () => {
  const button = read('src/OpenMacScreenButton.tsx');
  expect(button).not.toContain('windows-viewer');
  expect(button).not.toContain('isWindowsClient');
  expect(Object.keys(OPEN_MAC_SCREEN_COPY)).not.toContain('windowsViewer');
  const rust = read('src-tauri/src/screen_helper.rs');
  const command = rust.slice(rust.indexOf('pub(crate) async fn open_viewer_for_mac('), rust.indexOf('\n}\n', rust.indexOf('pub(crate) async fn open_viewer_for_mac(')));
  const windows = command.indexOf('#[cfg(target_os = "windows")]');
  // The same two checks run first on every platform; only then does Windows take its own path.
  expect(command.indexOf('caller_allowed(window.label())')).toBeLessThan(windows);
  expect(command.indexOf('device_id(&device_id)')).toBeLessThan(windows);
  expect(command).toContain('crate::screen_viewer_windows::open_for_mac(window, device_id)');
  expect(command.indexOf('crate::screen_viewer_windows::open_for_mac')).toBeLessThan(command.indexOf('blocking('));
});

test('the windows the button offers itself in are exactly the ones Rust accepts', () => {
  const rust = read('src-tauri/src/screen_helper.rs');
  expect(rust).toContain('pub(super) fn caller_allowed(label: &str) -> bool { label == "main" || label == crate::rooms_window::LABEL }');
  expect(read('src-tauri/src/rooms_window.rs')).toContain('pub(crate) const LABEL:&str="agentstoz-rooms";');
  expect(rust).toContain('pub(crate) async fn open_viewer_for_mac(window: tauri::Window, device_id: String) -> Result<OpenMacResult, String>');
  expect(read('src-tauri/src/lib.rs').match(/screen_helper::open_viewer_for_mac,/g)).toHaveLength(1);
});

test('only the Viewer hook names the command, and it passes nothing but the device id', () => {
  // The Windows Viewer's page has no start command: Rust starts the session inside open_viewer_for_mac (SR-23).
  for (const file of ['src/ScreenViewerApp.tsx', 'src/screenViewerInput.ts', 'src/screenViewerWindow.ts']) {
    expect(read(file)).not.toContain('open_viewer_for_mac');
    expect(read(file)).not.toMatch(/screen_viewer_start|Session::start/);
  }
  const users = sources('src').filter(file => read(file).includes('open_viewer_for_mac')).sort();
  expect(users).toEqual(['src/remoteScreenClient.ts', 'src/useViewerHelper.ts']);
  expect(read('src/remoteScreenClient.ts')).toContain("invoke('open_viewer_for_mac', { deviceId })");
  const hook = read('src/useViewerHelper.ts');
  // The hook goes through the SDK's typed client, which is the one place the command is invoked.
  expect(hook.match(/remoteScreen\.openViewerForMac\(deviceId\)/g)).toHaveLength(1);
  // Not reachable from the sidecar, MCP, voice or the phone: none of them names it.
  for (const file of ['api-server.ts', ...sources('scripts')].filter(file => /\.(ts|mjs)$/.test(file))) {
    expect(read(file)).not.toContain('open_viewer_for_mac');
  }
  for (const file of sources('src').filter(file => /voice|Voice|remoteControl|Remote|agentstoz-use-mcp|mcp/i.test(file))) {
    expect(read(file)).not.toContain('openMacScreen');
  }
});

test('the button is mounted in the device room header, on a task waiting for the person, and once in the Workroom device switch', () => {
  const rooms = read('src/AgentsToZRoomsApp.tsx'), workroom = read('src/WorkroomDeviceSwitch.tsx');
  // P1 (2026-11-28): a task stopped on that Mac's screen puts 「화면 보기」 on its confirm card too — nowhere else.
  expect(rooms.match(/<OpenMacScreenButton /g)).toHaveLength(2);
  const confirm = rooms.slice(rooms.indexOf('data-testid="rooms-request-attention"'), rooms.indexOf('{checkButton}', rooms.indexOf('data-testid="rooms-request-attention"')));
  expect(confirm).toContain('<OpenMacScreenButton deviceId={deviceId} platform={platform} name={deviceName}');
  expect(rooms).toContain('<OpenMacScreenButton deviceId={deviceId} platform={room.platform} name={room.name} buttonClass="rooms-button" hintClass="rooms-hint"/>');
  const room = rooms.indexOf('data-testid="rooms-device" data-device={deviceId}>');
  const head = rooms.slice(rooms.indexOf('<header className="rooms-pane__head">', room), rooms.indexOf('</header>', room));
  expect(head).toContain('<OpenMacScreenButton ');
  expect(workroom.match(/<OpenMacScreenButton /g)).toHaveLength(1);
  expect(workroom).toContain('{device&&<OpenMacScreenButton deviceId={device.deviceId} platform={device.platform}');
  const button = read('src/OpenMacScreenButton.tsx');
  // No colour literals: the button reuses each surface's own classes.
  expect(button).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
  expect(button).toContain('disabled data-testid="open-mac-screen"');
});

// 2026-11-09: when the Viewer's update waits because it runs, the main app brings that older copy forward as it is and
// quits nothing. The button says so with the next step instead of reading as a plain success.
test('an older running Viewer is named with ⌘Q and pressing again, never as a plain success', () => {
  const older = openMacScreenLine({verified: true, olderViewer: true}, '1호');
  expect(older).toBe(OPEN_MAC_SCREEN_COPY.olderViewer('1호'));
  expect(older).toContain('‘1호’');
  expect(older).toContain('Viewer를 ⌘Q로 끝내고 「화면 보기」를 다시 누르면 새 버전으로 엽니다.');
  expect(older).toContain(`「${OPEN_MAC_SCREEN_COPY.button}」`);
  expect(older).not.toContain('\n');
  expect(openMacScreenLine({verified: false, olderViewer: true}, '1호')).toBe(older);
  expect(openMacScreenLine({verified: true, olderViewer: false}, '1호')).toBe(OPEN_MAC_SCREEN_COPY.opened('1호'));
  expect(openMacScreenLine({verified: false, olderViewer: false}, '1호')).toBe(OPEN_MAC_SCREEN_COPY.unverified);
  expect(openMacScreenLine(null, '1호')).toBe(OPEN_MAC_SCREEN_COPY.unverified);
  const rust = read('src-tauri/src/screen_helper.rs');
  expect(rust).toContain('pub(crate) struct OpenMacResult {\n    verified: bool,\n    older_viewer: bool,\n}');
  expect(rust).toContain('let waiting = matches!(installed, Ok(Some(InstallOutcome::Deferred(_))));');
  expect(rust).toContain('|| open_noting_update(&VIEWER)');
  expect(read('src/OpenMacScreenButton.tsx')).toContain('setLine(openMacScreenLine(await openMacScreen(deviceId),name));');
});

test('a device whose OS is unknown shows one line and no button', () => {
  const button = read('src/OpenMacScreenButton.tsx');
  const unknown = button.slice(button.indexOf("if(offer==='unknown')"), button.indexOf('\n', button.indexOf("if(offer==='unknown')")));
  expect(unknown).toContain('data-testid="open-mac-screen-note" data-reason="os-unknown">{OPEN_MAC_SCREEN_COPY.unknownOs(name)}</span>;');
  expect(unknown).not.toContain('<button');
  expect(button.indexOf("if(offer==='unknown')")).toBeLessThan(button.indexOf('<button type="button" className={buttonClass} disabled={opening}'));
  const line = OPEN_MAC_SCREEN_COPY.unknownOs('1호');
  expect(line).toContain('OS를 알려 주지 않아');
  expect(line).toContain(' · ');
  expect(line).toContain('최신 AgentsToZ를 열면 나타납니다.');
  expect(line).not.toContain('\n');
});

// 2026-11-09 review: the line said 「이 기기가 아직 OS를 알려 주지 않아」 for the other device, while the Workroom's device row
// labels this Mac's own tab 「이 기기」 right above it. It names the device it is about.
test('the unknown-OS line names that device, never 「이 기기」', () => {
  const line = OPEN_MAC_SCREEN_COPY.unknownOs('1호');
  expect(line.startsWith('‘1호’ 기기가 아직 OS를 알려 주지 않아 「화면 보기」가 없습니다')).toBe(true);
  expect(line).not.toContain('이 기기');
  expect(read('src/WorkroomDeviceSwitch.tsx')).toContain(":'이 기기';");
});
