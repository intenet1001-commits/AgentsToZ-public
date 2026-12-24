import type {workModeCopy} from './i18n';
import type {ScreenHelperStatus} from './remoteScreenClient';
export type {ScreenHelperState,ScreenHelperStatus} from './remoteScreenClient';

/** 「새 버전으로 다시 열기」: offered (`ready`), shown off while someone views this Mac (`viewing`), or not shown. */
export type ScreenRestart='ready'|'viewing'|null;
type Copy=ReturnType<typeof workModeCopy>;

/**
 * The work-mode panel's 「아이폰·아이패드로 이 Mac 보기」 lines (DESIGN 「덮개 닫힘」): one status line and what still
 * needs doing. The helper is a separate app, so the panel says where it is and opens it; switching it on and adding a
 * device stay in that app behind Touch ID.
 */
export function screenHelperLines(status:ScreenHelperStatus,copy:Copy):{line:string;notes:string[];canOpen:boolean;restart:ScreenRestart} {
  // Only the selected installation's own instance is `running`. Other paths and failed observations are blockers,
  // never a claim that this installed copy is open or current. The native open command repeats these checks.
  const canOpen=status.supported&&!status.otherInstanceRunning&&!status.instanceStatusUnknown;
  const state=status.running&&!status.instanceStatusUnknown?status.state:null;
  // 「새 버전으로 다시 열기」 (restart_screen_helper): offered only for this installed copy whose update waits while it runs
  // and whose own status was read; off while someone views this Mac. The native command repeats every check.
  const restart:ScreenRestart=status.updatePending&&status.running&&state&&canOpen?(state.viewing?'viewing':'ready'):null;
  // With the button the note points at it; without one (another copy, unread status) it says how to finish by hand.
  const notes=[status.updatePending&&(restart?copy.screenUpdatePending:copy.screenUpdatePendingQuit),state?.viewing&&copy.screenViewing,
    state&&!state.capture&&copy.screenNoCapture,state&&!state.control&&copy.screenNoControl,
    state?.loginItem==='approval'&&copy.screenLoginApproval].filter((note):note is string=>!!note);
  if(status.instanceStatusUnknown)return {line:copy.screenInstanceUnknown,notes,canOpen,restart};
  if(status.otherInstanceRunning)return {line:copy.screenOtherInstance,notes,canOpen,restart};
  if(!status.running)return {line:status.installed?copy.screenStopped:copy.screenMissing,notes,canOpen,restart};
  if(!state)return {line:copy.screenUnknown,notes,canOpen,restart};
  const line=state.power==='off'?copy.screenOff:state.power==='starting'?copy.screenStarting:state.power==='waiting'?copy.screenWaiting
    :state.devices>0?copy.screenOn.replace('{n}',String(state.devices)):copy.screenOnNone;
  return {line,notes,canOpen,restart};
}
