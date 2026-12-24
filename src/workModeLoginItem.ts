import type {workModeCopy} from './i18n';
import type {WorkModeLoginItem} from './workModeClient';

/** What the work-mode panel shows for 「Mac을 다시 켜면 앱 자동으로 열기」, or null where there is no login item to show. */
export interface WorkModeLoginItemView {
  /** The applied-state value next to the row's label. */
  value: string;
  /** The one switch button: what pressing it asks for. */
  action: {enabled: boolean; label: string};
  /** Only while macOS waits for the person's approval in System Settings. */
  approve: string | null;
}

export function workModeLoginItemView(item: WorkModeLoginItem | undefined, copy: ReturnType<typeof workModeCopy>): WorkModeLoginItemView | null {
  if (!item || item.state === 'unsupported') return null;
  // A pending approval is already registered: the switch turns it off, the other button finishes turning it on.
  const off = item.state === 'off';
  return {
    value: item.state === 'on' ? copy.enabled : item.state === 'approval' ? copy.loginItemApproval : copy.disabled,
    action: off ? {enabled: true, label: copy.loginItemEnable} : {enabled: false, label: copy.loginItemDisable},
    approve: item.state === 'approval' ? copy.loginItemApprove : null,
  };
}
