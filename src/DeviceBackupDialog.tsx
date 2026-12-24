import {useEffect,useRef,type ReactNode} from 'react';
import {X as XIcon} from 'lucide-react';
import {restoreDialogFocus} from './dialogFocus';

/**
 * The App's dialog around 「기기 백업·이식」 (도구 및 설정). The panel (src/DeviceBackupPanel.tsx) draws its own heading
 * and is loaded lazily by the App inside this shell; this file never imports it. Escape is the App's dialog chain, and a
 * press on the scrim does not close it — the exclusions chosen for a plan would be lost by a stray click. A backup that
 * is running keeps running on this Mac when the dialog closes; opening it again follows that run.
 */
export function DeviceBackupDialog({onClose,children}:{onClose:()=>void;children:ReactNode}){
  const closeRef=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    const opener=document.activeElement instanceof HTMLElement?document.activeElement:null;
    closeRef.current?.focus({preventScroll:true});
    return()=>restoreDialogFocus(opener);
  },[]);
  return <div data-testid="device-backup-scrim" className="fixed inset-0 z-[9500] flex items-center justify-center bg-[var(--dialog-scrim)] p-4 backdrop-blur-sm">
    <div role="dialog" aria-modal="true" aria-label="기기 백업·이식" data-testid="device-backup-dialog"
      className="relative flex max-h-[calc(var(--ui-viewport-height,100dvh)-32px)] w-full max-w-2xl flex-col overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--bg-card)] p-4 pt-10 shadow-[var(--dialog-shadow)]">
      <button ref={closeRef} type="button" data-testid="device-backup-close" onClick={onClose} aria-label="닫기"
        className="absolute right-3 top-3 rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"><XIcon className="h-4 w-4" aria-hidden="true"/></button>
      {children}
    </div>
  </div>;
}
