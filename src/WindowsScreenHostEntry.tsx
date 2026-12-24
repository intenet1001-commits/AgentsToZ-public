import {MonitorSmartphone} from 'lucide-react';
import {QRCodeSVG} from 'qrcode.react';
import {windowsScreenHostCopy,workspaceToolsCopy,type Lang} from './i18n';
import {useWindowsScreenHost,type WindowsScreenHostStatus} from './useWindowsScreenHost';

type Copy=ReturnType<typeof windowsScreenHostCopy>;

/** One line that says what this PC is doing right now, never more than the native status proves. */
export function windowsScreenHostLine(status:WindowsScreenHostStatus,copy:Copy):string{
  if(!status.configured)return copy.notConfigured;
  if(!status.registered)return copy.notRegistered;
  if(status.session)return copy.inSession.replace('{name}',status.session.controllerName)+' · '+(status.session.canControl?copy.canControl:copy.viewOnly);
  switch(status.phase){
    case 'preparing':return copy.preparing;
    case 'no-watcher':return copy.noWatcher;
    case 'ready':return copy.ready;
    case 'unavailable':return copy.unavailable.replace('{code}',status.code??'?');
    default:return copy.off;
  }
}

/** 「Mac 연결」 on Windows: allow this PC to be viewed and controlled, see who is connected, take input back. */
export function WindowsScreenHostEntry({lang}:{lang:Lang}){
  const copy=windowsScreenHostCopy(lang),labels=workspaceToolsCopy(lang);
  const host=useWindowsScreenHost(),status=host.status;
  if(status&&!status.supported)return null;
  const busy=host.pending!==null,canTurnOn=!!status&&status.configured&&status.registered;
  return <div className="workspace-screen-entry workspace-mac-connection" data-testid="workspace-windows-screen-host">
    <strong><MonitorSmartphone size={15} aria-hidden="true"/>{labels.macConnection}</strong>
    <p>{copy.hint}</p>
    <p data-testid="windows-screen-host-status" role="status">{status?windowsScreenHostLine(status,copy):host.failed?copy.unknown:copy.checking}</p>
    {status?.sharing&&status.inputHeld&&<p className="workspace-mac-connection__note">{copy.inputHeld}</p>}
    {status?.sharing
      ?<button type="button" data-testid="windows-screen-host-off" disabled={busy} onClick={()=>void host.setSharing(false)}>{copy.turnOff}</button>
      :<button type="button" data-testid="windows-screen-host-on" disabled={busy||!canTurnOn} onClick={()=>void host.setSharing(true)}>{host.pending==='set_windows_screen_host_sharing'?copy.confirming:copy.turnOn}</button>}
    {status?.session&&<>
      {status.session.canControl&&(status.inputHeld
        ?<button type="button" data-testid="windows-screen-host-resume" disabled={busy} onClick={()=>void host.resumeInput()}>{host.pending==='resume_windows_screen_host_input'?copy.confirming:copy.resumeInput}</button>
        :<button type="button" data-testid="windows-screen-host-pause" disabled={busy} onClick={()=>void host.pauseInput()}>{copy.pauseInput}</button>)}
      <button type="button" data-testid="windows-screen-host-end" disabled={busy} onClick={()=>void host.endSession()}>{copy.endSession}</button>
    </>}
    {status?.sharing&&status.phoneWatching&&!status.session&&<p className="workspace-mac-connection__note" data-testid="windows-screen-host-phone-watching">{copy.phoneWatching}</p>}
    {status?.notice&&<p className="workspace-mac-connection__note" data-testid="windows-screen-host-notice">{status.notice}</p>}
    {status&&status.configured&&status.registered&&<WindowsScreenPhones status={status} host={host} copy={copy} lang={lang} busy={busy}/>}
    {host.error&&<p role="alert">{host.error}</p>}
  </div>;
}

/** 「iPhone·iPad 직접 등록 · QR…」 and the phones registered at this PC, as on the Mac's Screen window. */
function WindowsScreenPhones({status,host,copy,lang,busy}:{status:WindowsScreenHostStatus;host:ReturnType<typeof useWindowsScreenHost>;copy:Copy;lang:Lang;busy:boolean}){
  const qr=status.qr,canStart=status.pushConfigured&&status.sharing&&!status.session;
  const why=!status.pushConfigured?copy.qrNoRelay:!canStart?copy.qrNeedsSharing:null;
  return <div data-testid="windows-screen-phones">
    {!qr&&<button type="button" data-testid="windows-screen-phone-qr" disabled={busy||!canStart} onClick={()=>void host.startQr()}>{copy.qrButton}</button>}
    {!qr&&why&&<p className="workspace-mac-connection__note">{why}</p>}
    {qr?.phase==='waiting'&&<div data-testid="windows-screen-phone-qr-code">
      <p>{copy.qrScan}</p>
      <QRCodeSVG value={qr.text} size={192} level="M" marginSize={4}/>
      <p>{copy.qrExpires.replace('{s}',String(qr.expiresInSecs))}</p>
      <button type="button" data-testid="windows-screen-phone-qr-close" disabled={busy} onClick={()=>void host.cancelQr()}>{copy.qrClose}</button>
    </div>}
    {qr?.phase==='confirm'&&<div data-testid="windows-screen-phone-qr-confirm">
      <p>{copy.qrCompare.replace('{name}',qr.deviceName??'').replace('{model}',qr.deviceModel??'')}</p>
      <p style={{fontSize:'1.6em',letterSpacing:'0.2em',fontVariantNumeric:'tabular-nums'}} data-testid="windows-screen-phone-qr-sas">{qr.sas}</p>
      <button type="button" data-testid="windows-screen-phone-qr-approve" disabled={busy} onClick={()=>void host.approveQr()}>{host.pending==='approve_windows_screen_phone_qr'?copy.confirming:copy.qrApprove}</button>
      <button type="button" data-testid="windows-screen-phone-qr-refuse" disabled={busy} onClick={()=>void host.cancelQr()}>{copy.qrRefuse}</button>
    </div>}
    {status.phonesError&&<p role="alert">{status.phonesError}</p>}
    {status.phones.length>0&&<>
      <p><strong>{copy.phonesTitle}</strong></p>
      <ul data-testid="windows-screen-phone-list">{status.phones.map(p=><li key={p.id}>
        {p.name} · {p.model} · {copy.phoneExpires.replace('{date}',new Date(p.expiresAt).toLocaleDateString(lang))}
        {' '}<button type="button" data-testid={`windows-screen-phone-revoke-${p.id.slice(0,12)}`} disabled={busy} onClick={()=>void host.revokePhone(p.id)}>{copy.revoke}</button>
      </li>)}</ul>
    </>}
  </div>;
}
