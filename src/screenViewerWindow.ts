/**
 * The Windows Viewer's two windows (docs/design/windows-screen-2026-11-08/DESIGN.md 4단계). Rust creates both
 * (src-tauri/src/screen_viewer_windows.rs): `screen-viewer` for registration, `screen-viewer-<device id>` for one Mac's
 * screen. The query only picks which page renders; the session itself is bound to the window label in Rust, so a
 * hand-written query reaches no session.
 */
export type ScreenViewerRoute={kind:'home'}|{kind:'session';deviceId:string};

const DEVICE=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function parseScreenViewerWindow(search:string):ScreenViewerRoute|null{
  if(!search.startsWith('?screen-viewer='))return null;
  const params=new URLSearchParams(search),keys=[...params.keys()];
  if(new Set(keys).size!==keys.length)return null;
  const kind=params.get('screen-viewer');
  if(kind==='home'&&keys.length===1)return {kind:'home'};
  const deviceId=params.get('device')??'';
  if(kind==='session'&&keys.length===2&&DEVICE.test(deviceId))return {kind:'session',deviceId};
  return null;
}
