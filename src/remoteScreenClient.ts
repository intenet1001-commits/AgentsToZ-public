/**
 * Mirrors src-tauri/src/screen_helper.rs: installation observations and the last state AgentsToZ Screen wrote.
 * `waiting` is on but not
 * accepting connections, because the Mac is not on a network approved in AgentsToZ Screen.
 */
export interface ScreenHelperState {power:'off'|'starting'|'on'|'waiting';viewing:boolean;devices:number;capture:boolean;control:boolean;loginItem:'on'|'off'|'approval'}
export interface ScreenHelperStatus {
  supported: boolean;
  installed: boolean;
  running: boolean;
  updatePending: boolean;
  otherInstanceRunning: boolean;
  instanceStatusUnknown: boolean;
  state: ScreenHelperState | null;
}

export interface ViewerHelperStatus {
  supported: boolean;
  installed: boolean;
  bundled: boolean;
  running: boolean;
  updatePending: boolean;
  otherInstanceRunning: boolean;
  instanceStatusUnknown: boolean;
  embeddedInstanceRunning?: boolean;
}

export interface OpenMacScreenResult {
  verified: boolean;
  /** An older running viewer may be brought forward without quitting it. */
  olderViewer: boolean;
}

interface RemoteScreenCommands {
  get_screen_helper: { arguments: undefined; result: ScreenHelperStatus };
  open_screen_helper: { arguments: undefined; result: { verified: boolean } };
  restart_screen_helper: { arguments: undefined; result: { verified: boolean } };
  get_viewer_helper: { arguments: undefined; result: ViewerHelperStatus };
  open_viewer_helper: { arguments: undefined; result: { verified: boolean } };
  open_viewer_for_mac: { arguments: { deviceId: string }; result: OpenMacScreenResult };
}

export type RemoteScreenNativeInvoker = <Command extends keyof RemoteScreenCommands>(
  command: Command,
  ...args: RemoteScreenCommands[Command]['arguments'] extends undefined ? [] : [RemoteScreenCommands[Command]['arguments']]
) => Promise<RemoteScreenCommands[Command]['result']>;

/** Opening Viewer hands selection to the native helper. Even a verified open does not prove a remote connection. */
export function createRemoteScreenClient(invoke: RemoteScreenNativeInvoker) {
  return {
    screenStatus: () => invoke('get_screen_helper'),
    openScreen: () => invoke('open_screen_helper'),
    restartScreen: () => invoke('restart_screen_helper'),
    viewerStatus: () => invoke('get_viewer_helper'),
    openViewer: () => invoke('open_viewer_helper'),
    openViewerForMac: (deviceId: string) => invoke('open_viewer_for_mac', { deviceId }),
  };
}
