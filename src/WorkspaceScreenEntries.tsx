import {isTauri} from '@tauri-apps/api/core';
import {MonitorSmartphone} from 'lucide-react';
import {workModeCopy,workspaceToolsCopy,type Lang} from './i18n';
import {screenHelperLines} from './workModeScreenHelper';
import {useScreenHelper} from './useScreenHelper';
import {useWorkspaceToolsOpen} from './components/WorkspaceTools';
import {isWindowsClient} from './clientPlatform';
import {WindowsScreenHostEntry} from './WindowsScreenHostEntry';

/** Opens the signed helper's UI only. It neither chooses a remote Mac nor starts a screen session. On Windows the
 * same panel is this PC as a receiver (WindowsScreenHostEntry); the Mac helper does not exist there. */
export function WorkspaceScreenEntries({lang}:{lang:Lang}){
  const open=useWorkspaceToolsOpen();
  if(!open||!isTauri())return null;
  return isWindowsClient()?<WindowsScreenHostEntry lang={lang}/>:<MountedScreenEntries lang={lang}/>;
}
function MountedScreenEntries({lang}:{lang:Lang}){
  const copy=workModeCopy(lang),labels=workspaceToolsCopy(lang);
  const screen=useScreenHelper(copy.screenUnverified);
  const lines=screen.status?screenHelperLines(screen.status,copy):null;
  const visible=screen.status===null || screen.status.supported || screen.statusFailed;
  // `devices` counts legacy QR registrations, not community membership or current admission.
  const sharingOn=screen.status?.running&&!screen.status.otherInstanceRunning&&!screen.status.instanceStatusUnknown&&screen.status.state?.power==='on';
  if(!visible)return null;
  return <div className="workspace-screen-entry workspace-mac-connection" data-testid="workspace-screen-entry">
    <strong><MonitorSmartphone size={15} aria-hidden="true"/>{labels.macConnection}</strong>
    <p>{labels.macConnectionHint}</p>
    <p className="workspace-mac-connection__note" data-testid="workspace-phone-connect-hint">{labels.phoneConnectHint}</p>
    <p data-testid="workspace-screen-status" role="status">{sharingOn?labels.sharingOn:lines?.line??(screen.statusFailed?copy.screenInstanceUnknown:copy.checking)}</p>
    {lines?.notes.map(note=><p className="workspace-mac-connection__note" key={note}>{note===copy.screenUpdatePending?labels.updatePending:note}</p>)}
    {lines?.restart&&<button type="button" data-testid="workspace-screen-restart" disabled={screen.opening||lines.restart==='viewing'} onClick={()=>void screen.restart()}>{screen.opening?copy.screenRestarting:copy.screenRestart}</button>}
    <button type="button" data-testid="workspace-screen-open" disabled={screen.opening||!lines?.canOpen} onClick={()=>void screen.open()}>{screen.opening?copy.screenOpening:labels.macConnectionOpen}</button>
    {screen.note&&<p role="status">{screen.note}</p>}{screen.error&&<p role="alert">{screen.error}</p>}
  </div>;
}
