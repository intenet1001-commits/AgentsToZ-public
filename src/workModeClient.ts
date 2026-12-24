/** Client contracts for the host's native Work Mode commands. */
export interface WorkModeLid {
  supported: boolean;
  granted: boolean;
  state: 'off' | 'active' | 'lowBattery' | 'hot' | 'external';
  error?: string | null;
}

/**
 * 「Mac을 다시 켜면 앱 자동으로 열기」: this app's macOS login item. `approval` means registered but still to be allowed in
 * System Settings; `unsupported` (Windows, Linux, a development run) has nothing to show. Absent from older hosts.
 */
export interface WorkModeLoginItem {
  state: 'on' | 'off' | 'approval' | 'unsupported';
  error?: string | null;
}

export interface WorkModeStatus {
  supported: boolean;
  revision: number;
  endsAt: number | null;
  keepDisplayOn: boolean;
  alwaysOn?: boolean;
  lid?: WorkModeLid;
  loginItem?: WorkModeLoginItem;
}

export interface WorkModeSettings {
  minutes: number;
  keepDisplayOn: boolean;
  alwaysOn?: boolean;
  closedLid?: boolean;
}

export interface NativeCapabilityCommands {
  get_work_mode: { arguments: undefined; result: WorkModeStatus };
  set_work_mode: { arguments: WorkModeSettings; result: WorkModeStatus };
  set_closed_lid_grant: { arguments: { granted: boolean; prompt: string }; result: WorkModeStatus };
  set_login_item: { arguments: { enabled: boolean }; result: WorkModeStatus };
  /** Resolves once System Settings was asked to show Login Items; macOS does not say whether it did. */
  open_login_item_settings: { arguments: undefined; result: void };
}

export type WorkModeNativeInvoker = <Command extends keyof NativeCapabilityCommands>(
  command: Command,
  ...args: NativeCapabilityCommands[Command]['arguments'] extends undefined
    ? [] : [NativeCapabilityCommands[Command]['arguments']]
) => Promise<NativeCapabilityCommands[Command]['result']>;

/** The host owns the power assertion and presents its native closed-lid approval dialog. */
export function createWorkModeClient(invoke: WorkModeNativeInvoker) {
  return {
    status: () => invoke('get_work_mode'),
    set: (settings: WorkModeSettings) => invoke('set_work_mode', settings),
    requestClosedLidGrant: (granted: boolean, prompt: string) => invoke('set_closed_lid_grant', { granted, prompt }),
    /** A setting of its own: starting 연중무휴 turns it on, but 「지금 퇴근」 never changes it. */
    setLoginItem: (enabled: boolean) => invoke('set_login_item', { enabled }),
    openLoginItemSettings: () => invoke('open_login_item_settings'),
  };
}
