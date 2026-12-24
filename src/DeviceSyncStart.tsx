import {useEffect,useRef,useState} from 'react';
import {MacSetupPanel} from './MacSetupPanel';
import {OnboardingCloudPanel} from './OnboardingCloudPanel';
import {PlatformCliSettings} from './PlatformCliSettings';
import {readServiceAccountReadiness,serviceAccountReady} from './ServiceAccountOnboarding';
import type {PlatformCliAccount} from './platformCliProtocol';
import type {PlatformCliSetupStatus} from './platformCliSetup';
import {deviceSyncCopy,fillDeviceSync,type Lang} from './i18n';
import './HelpdeskPanel.css';

type Readiness={state:'checking'}|{state:'failed'}|{state:'ready';setup:PlatformCliSetupStatus[];accounts:PlatformCliAccount[]};
const secondary='min-h-11 rounded-xl border border-[var(--line)] px-4 py-2 text-sm disabled:opacity-50';

/**
 * 앱 설정 → 기기·동기화 →「동기화 시작」 on the Mac app (2026-12-18). One flow for the first computer and every next one:
 * the person signs in to Supabase once in the browser; the app then finds the storage that account already uses and joins
 * it, or creates free storage when there is none (OnboardingCloudPanel, Contract 1). Step 2 starts by itself as soon as the
 * same readiness check the helpdesk uses sees a signed-in account.
 */
export function DeviceSyncStart({language,onConnected,onOpenAdvanced,onClose}:{language:Lang;onConnected:(jobId:string)=>void;onOpenAdvanced?:()=>void;onClose:()=>void}){
  const copy=deviceSyncCopy(language);
  const [readiness,setReadiness]=useState<Readiness>({state:'checking'});
  const [checkFailed,setCheckFailed]=useState(false),[revision,setRevision]=useState(0),[otherAccount,setOtherAccount]=useState(false);
  const generation=useRef(0),panel=useRef<HTMLElement>(null);
  // In a small window the first button sat below the fold and nothing on screen said to scroll. The panel is
  // short until the sign-in check answers, so align it again then. A later re-check never moves the page.
  useEffect(()=>{panel.current?.scrollIntoView({block:'start'});},[readiness.state]);
  useEffect(()=>{
    const epoch=++generation.current;setCheckFailed(false);
    // A later re-check keeps the last good answer on screen: step 2 must not unmount mid-connection.
    void readServiceAccountReadiness().then(value=>{if(epoch===generation.current)setReadiness({state:'ready',...value});})
      .catch(()=>{if(epoch!==generation.current)return;setCheckFailed(true);setReadiness(r=>r.state==='ready'?r:{state:'failed'});});
    return()=>{generation.current++;};
  },[revision]);
  const recheck=()=>setRevision(v=>v+1);
  const setup=readiness.state==='ready'?readiness.setup:[],accounts=readiness.state==='ready'?readiness.accounts:[];
  const signedIn=serviceAccountReady('supabase',setup,accounts);
  const installed=setup.find(row=>row.provider==='supabase')?.installed;
  const eligible=accounts.filter(a=>a.provider==='supabase'&&a.state==='ready'&&!!a.verifiedEmail&&a.source!=='default');
  const showSignIn=readiness.state==='ready'&&(!signedIn||otherAccount);
  return <section ref={panel} aria-labelledby="device-sync-start-title" data-testid="device-sync-start" className="scroll-mt-4 space-y-4 rounded-xl border border-[var(--accent-line)] p-4">
    <div className="flex items-start justify-between gap-3">
      <div><h4 id="device-sync-start-title" className="font-semibold">{copy.startTitle}</h4><p className="mt-1 text-xs leading-5 text-[var(--ink-3)]">{copy.startIntro}</p></div>
      <button type="button" className={secondary+' shrink-0 whitespace-nowrap'} data-testid="device-sync-start-close" onClick={onClose}>{copy.close}</button>
    </div>
    <ol className="space-y-4">
      <li data-testid="device-sync-step-sign-in" data-state={readiness.state==='ready'?(signedIn?'done':'needed'):readiness.state}>
        <h5 className="text-sm font-semibold">{copy.signInTitle}</h5>
        {readiness.state==='checking'&&<p role="status" className="mt-1 text-sm">{copy.signInChecking}</p>}
        {readiness.state==='failed'&&<div className="mt-1 space-y-2"><p role="alert" className="text-sm">{copy.signInFailed}</p><button type="button" className={secondary} onClick={recheck}>{copy.recheck}</button></div>}
        {readiness.state==='ready'&&signedIn&&!otherAccount&&<div className="mt-1 flex flex-wrap items-center gap-2">
          <p role="status" className="text-sm">✓ {eligible.length===1?fillDeviceSync(copy.signedIn,{email:eligible[0]!.verifiedEmail!}):fillDeviceSync(copy.signedInMany,{count:eligible.length})}</p>
          <button type="button" className={secondary} onClick={()=>setOtherAccount(true)}>{copy.otherAccount}</button>
        </div>}
        {checkFailed&&readiness.state==='ready'&&<p role="alert" className="mt-1 text-xs">{copy.signInFailed}</p>}
        {showSignIn&&<div className="mt-2 space-y-2">
          <p className="text-xs leading-5">{copy.signInHelp}</p>
          <p className="text-xs leading-5 text-[var(--ink-3)]">{copy.sameAccountHint}</p>
          {installed===false
            ?<><p className="text-xs leading-5">{copy.programHelp}</p><MacSetupPanel focusedTool="supabase" focusedName={copy.programName} primaryLabel={copy.programInstall} onPrepared={recheck}/>
              <button type="button" className={secondary} onClick={recheck}>{copy.recheck}</button></>
            :<PlatformCliSettings key="device-sync-supabase" expanded newcomer language={language} projects={[]} initialProvider="supabase" purpose="app-sync-account"
              onVerified={()=>{setOtherAccount(false);recheck();}}/>}
          {otherAccount&&<button type="button" className={secondary} onClick={()=>setOtherAccount(false)}>{copy.close}</button>}
        </div>}
      </li>
      <li data-testid="device-sync-step-connect">
        <h5 className="text-sm font-semibold">{copy.connectTitle}</h5>
        {signedIn
          ?<OnboardingCloudPanel accounts={accounts} language={language} onReady={onConnected} onOpenExisting={onOpenAdvanced??onClose} onOpenAdvanced={onOpenAdvanced}/>
          :<p className="mt-1 text-sm text-[var(--ink-3)]">{copy.connectWaiting}</p>}
      </li>
    </ol>
  </section>;
}
