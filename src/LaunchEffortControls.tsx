import {useCallback, useEffect, useRef, useState, type ReactNode} from 'react';
import {t,type Lang,type TKey} from './i18n';
import {terminalLocalRequest} from './aiTerminalClient';
import {AI_TERMINAL_PREFIX} from './aiTerminalProtocol';
import {isWindowsClient} from './clientPlatform';
import {requestComputerUse} from './computerUseClient';
import {requestModelAuto,type ModelAutoRequest} from './ModelAutoControls';
import {
  applyAutoChangeScope, autoChangeScopeOtherSurfaces, autoChangeScopeWrites, readAutoChangeScope,
  type AutoChangeScope, type AutoChangeSurface, type AutoChangeWrite,
} from './autoChangeScope';
import {MODEL_AUTO_CHANGED,type ModelAutoMode} from './workroomModelAutoProtocol';
import {EFFORT_MODE_CHANGED,isWorkroomEffortMode,isWorkroomEffortRaiseMode,type WorkroomEffortMode,type WorkroomEffortRaiseMode} from './workroomEffortMode';

export type LaunchEffortRequest = (mode?: WorkroomEffortMode) => Promise<WorkroomEffortMode>;
/**
 * Why desktop effort auto is on but cannot act (2026-12-12, effort coverage audit slice 1): the Main link closed and only
 * reopening the app helps, Control is not connected, Computer Use is off, or the stopped-conversation record is unreadable.
 */
export type DesktopEffortBlock = 'restart-required'|'control-unavailable'|'access-off'|'stops-unreadable';
/** A desktop read may also say the saved choice could not be read (shown as 「끔(읽기 실패)」) and what keeps auto from acting. */
export type EffortModeReading = WorkroomEffortMode | {mode: WorkroomEffortMode; unreadable?: boolean; blocked?: DesktopEffortBlock};
export type DesktopEffortRequest = (mode?: WorkroomEffortMode) => Promise<EffortModeReading>;

/** The block from the management effort status, only while the switch is on. An older host without `blocked` is read from
 *  its readiness fields; an unsupported device is not a block (its help line already says so). */
export function desktopEffortBlockOf(status: {automatic?: {enabled?: unknown}; setting?: {stops?: unknown}; readiness?: Record<string, unknown>} | null | undefined): DesktopEffortBlock | undefined {
  if (status?.automatic?.enabled !== true) return undefined;
  const ready = status.readiness ?? {};
  if (ready.platform === 'unsupported' || ready.blocked === 'unsupported') return undefined;
  if (ready.blocked === 'restart-required' || ready.restartRequired === true) return 'restart-required';
  if (ready.blocked === 'control-unavailable' || ready.control === 'unavailable') return 'control-unavailable';
  if (ready.blocked === 'access-off' || ready.access === 'off') return 'access-off';
  if (status.setting?.stops === 'unreadable') return 'stops-unreadable';
  return undefined;
}
const BLOCKED_KEYS: Record<DesktopEffortBlock, [TKey, TKey]> = {
  'restart-required': ['desktopEffortBlockedRestart', 'desktopEffortBlockedRestartHelp'],
  'control-unavailable': ['desktopEffortBlockedControl', 'desktopEffortBlockedControlHelp'],
  'access-off': ['desktopEffortBlockedAccess', 'desktopEffortBlockedAccessHelp'],
  'stops-unreadable': ['desktopEffortBlockedStops', 'desktopEffortBlockedStopsHelp'],
};
/** The warning chip on the desktop row: what stopped, and the one thing the person can do. */
export function DesktopEffortBlockedChip({lang, blocked}: {lang: Lang; blocked: DesktopEffortBlock}) {
  const [chip, help] = BLOCKED_KEYS[blocked];
  return <p role="status" data-testid="desktop-effort-blocked-chip" data-blocked={blocked} style={{...HELP_STYLE, color: 'var(--text-primary)'}}>
    <span style={{display: 'inline-block', padding: '1px 7px', marginRight: 6, borderRadius: 999, border: '1px solid var(--ink-fbbf24)', color: 'var(--ink-fbbf24)', fontWeight: 600}}>{t(lang, chip)}</span>
    {t(lang, help)}
  </p>;
}

export const requestDesktopEffort: DesktopEffortRequest = async mode => {
  const status = await requestComputerUse({operation:'effort-status'});
  if (!isWorkroomEffortMode(status.mode) || !Number.isSafeInteger(status.automatic?.revision)) {
    throw Error('앱 에포트 설정을 확인하지 못했습니다. 실행 호스트를 업데이트하세요.');
  }
  if (!mode) {
    const blocked = desktopEffortBlockOf(status);
    return {mode: status.mode, unreadable: status.setting?.source === 'unreadable', ...(blocked ? {blocked} : {})};
  }
  if (status.mode === mode && status.setting?.source !== 'unreadable') return status.mode;
  const result = await requestComputerUse({operation:'effort-switch',mode,expectedRevision:status.automatic.revision});
  if (result.mode !== mode || result.automatic?.enabled !== (mode === 'auto')) {
    throw Error('앱 에포트 변경을 확인하지 못했습니다.');
  }
  return mode;
};

export const requestLaunchEffort: LaunchEffortRequest = async mode => {
  const result = await terminalLocalRequest(AI_TERMINAL_PREFIX, {
    operation: 'effort', effortModes: true, ...(mode ? {mode} : {}),
  });
  if (!isWorkroomEffortMode(result?.effort?.mode)) throw Error('에포트 설정을 확인하지 못했습니다. 실행 호스트를 업데이트한 뒤 다시 시도하세요.');
  return result.effort.mode;
};

/**
 * 「더 올리기」 (src/workroomEffortRaiseSetting.ts) through the same local `effort` operation, behind its own opt-in flag.
 * null: this host does not offer it (an older sidecar refused the flag on a read, or answered without it) — the control
 * is not shown. A write is sent once; its failure is shown, never retried.
 */
export interface EffortRaiseReading {mode: WorkroomEffortRaiseMode; unreadable: boolean}
export type LaunchEffortRaiseRequest = (mode?: WorkroomEffortRaiseMode) => Promise<EffortRaiseReading|null>;
export const requestLaunchEffortRaise: LaunchEffortRaiseRequest = async mode => {
  let result;
  try {
    result = await terminalLocalRequest(AI_TERMINAL_PREFIX, {operation: 'effort', effortModes: true, effortRaise: true, ...(mode ? {raise: mode} : {})});
  } catch (error) {
    if (mode) throw error;
    return null;
  }
  const raise = result?.effort?.raise;
  if (!raise || !isWorkroomEffortRaiseMode(raise.mode)) {
    if (mode) throw Error('「더 올리기」 설정을 확인하지 못했습니다. 실행 호스트를 업데이트한 뒤 다시 시도하세요.');
    return null;
  }
  return {mode: raise.mode, unreadable: raise.unreadable === true};
};

function reading(value: EffortModeReading): {mode: WorkroomEffortMode; unreadable: boolean; blocked?: DesktopEffortBlock} {
  const mode = typeof value === 'string' ? value : value?.mode;
  if (!isWorkroomEffortMode(mode)) throw Error('에포트 설정을 확인하지 못했습니다.');
  const blocked = typeof value === 'object' && value.blocked && Object.hasOwn(BLOCKED_KEYS, value.blocked) ? value.blocked : undefined;
  return {mode, unreadable: typeof value === 'object' && value.unreadable === true, ...(blocked ? {blocked} : {})};
}

const HELP_STYLE = {fontSize:11,color:'var(--text-muted)',lineHeight:1.5,margin:'6px 0 0'} as const;
/** The default first (owner 2026-12-21: 모델+에포트), then 에포트만 (keeps the former auto IDs), recommend, off. */
const SCOPES: readonly AutoChangeScope[] = ['model-effort','effort','recommend','off'];
const SCOPE_LABELS: Record<AutoChangeScope,TKey> = {off:'off',recommend:'adviceOnly',effort:'effortAutoDefault','model-effort':'scopeModelEffortDefault'};
const SURFACE_TITLE: Record<AutoChangeSurface,TKey> = {cli:'launchEffortTitle',desktop:'desktopEffort'};
const testId = (surface: AutoChangeSurface, scope: AutoChangeScope) =>
  surface === 'cli'
    ? ({off:'launch-effort-off',recommend:'launch-effort-recommend',effort:'launch-effort-toggle','model-effort':'launch-effort-model'} as const)[scope]
    : ({off:'desktop-effort-off',recommend:'desktop-effort-recommend',effort:'desktop-effort-auto','model-effort':'desktop-effort-model'} as const)[scope];

type SurfaceState = {mode: WorkroomEffortMode|null; unreadable: boolean; error: string; blocked?: DesktopEffortBlock};

/** One surface's mode: read on mount, focus and a change elsewhere. A read never overwrites a write in progress. */
function useSurfaceMode(request: (mode?: WorkroomEffortMode) => Promise<EffortModeReading>, pending: {current: boolean}) {
  const [state,setState]=useState<SurfaceState>({mode:null,unreadable:false,error:''});
  const revision=useRef(0),mounted=useRef(false);
  const read=useCallback(async()=>{
    if(pending.current)return;
    const stamp=revision.current;
    try{
      const observed=reading(await request());
      if(mounted.current&&stamp===revision.current)setState({...observed,error:''});
    }catch(e){
      if(mounted.current&&stamp===revision.current)setState(s=>({...s,error:e instanceof Error?e.message:String(e)}));
    }
  },[request,pending]);
  useEffect(()=>{
    mounted.current=true;
    void read();
    const refresh=()=>{if(document.visibilityState!=='hidden')void read();};
    window.addEventListener('focus',refresh);
    window.addEventListener(EFFORT_MODE_CHANGED,refresh);
    return ()=>{
      mounted.current=false;
      revision.current++;
      window.removeEventListener('focus',refresh);
      window.removeEventListener(EFFORT_MODE_CHANGED,refresh);
    };
  },[read]);
  const set=(next:Partial<SurfaceState>)=>{revision.current++;if(mounted.current)setState(s=>({...s,...next}));};
  return {state,read,set};
}

/** The Mac-wide model switch, read beside the two surfaces. A failed read is unknown (no scope is claimed for auto). */
function useModelSwitch(request: ModelAutoRequest, pending: {current: boolean}) {
  const [mode,setMode]=useState<ModelAutoMode|null>(null);
  const [error,setError]=useState('');
  const revision=useRef(0),mounted=useRef(false);
  const read=useCallback(async()=>{
    if(pending.current)return;
    const stamp=revision.current;
    try{const observed=await request();if(mounted.current&&stamp===revision.current){setMode(observed);setError('');}}
    catch(e){if(mounted.current&&stamp===revision.current){setMode(null);setError(e instanceof Error?e.message:String(e));}}
  },[request,pending]);
  useEffect(()=>{
    mounted.current=true;void read();
    const refresh=()=>{if(document.visibilityState!=='hidden')void read();};
    window.addEventListener('focus',refresh);window.addEventListener(MODEL_AUTO_CHANGED,refresh);
    return ()=>{mounted.current=false;revision.current++;window.removeEventListener('focus',refresh);window.removeEventListener(MODEL_AUTO_CHANGED,refresh);};
  },[read]);
  const set=(next:ModelAutoMode)=>{revision.current++;if(mounted.current){setMode(next);setError('');}};
  return {mode,error,read,set};
}

const NO_EFFORT_RAISE: LaunchEffortRaiseRequest = async () => null;
/** 「더 올리기」 beside the CLI surface: read on mount, focus and a change elsewhere; one write at a time. */
function useEffortRaise(request: LaunchEffortRaiseRequest, pending: {current: boolean}) {
  const [state,setState]=useState<{reading:EffortRaiseReading|null;busy:boolean;error:string}>({reading:null,busy:false,error:''});
  const revision=useRef(0),mounted=useRef(false),writing=useRef(false);
  const read=useCallback(async()=>{
    if(pending.current||writing.current)return;
    const stamp=revision.current;
    try{const observed=await request();if(mounted.current&&stamp===revision.current)setState(s=>({...s,reading:observed,error:''}));}
    catch{/* A failed read keeps what is shown. */}
  },[request,pending]);
  useEffect(()=>{
    mounted.current=true;void read();
    const refresh=()=>{if(document.visibilityState!=='hidden')void read();};
    window.addEventListener('focus',refresh);window.addEventListener(EFFORT_MODE_CHANGED,refresh);
    return ()=>{mounted.current=false;revision.current++;window.removeEventListener('focus',refresh);window.removeEventListener(EFFORT_MODE_CHANGED,refresh);};
  },[read]);
  const change=async(mode:WorkroomEffortRaiseMode)=>{
    if(pending.current||writing.current)return;
    writing.current=true;revision.current++;setState(s=>({...s,busy:true,error:''}));
    let changed=false;
    try{
      const observed=await request(mode);
      if(!observed||observed.mode!==mode)throw Error('「더 올리기」 변경을 확인하지 못했습니다.');
      changed=true;if(mounted.current)setState({reading:observed,busy:false,error:''});
    }catch(e){if(mounted.current)setState(s=>({...s,busy:false,error:e instanceof Error?e.message:String(e)}));}
    finally{writing.current=false;if(changed)window.dispatchEvent(new Event(EFFORT_MODE_CHANGED));}
  };
  return {state,change};
}

/**
 * 「자동 변경 범위」 (src/autoChangeScope.ts): one choice per surface — 끔 · 추천만 · 에포트만 · 모델+에포트. It composes the three
 * existing requests (CLI mode, desktop mode, the Mac-wide model switch) instead of a new route, so an older host and the
 * phone keep working unchanged. Writes go narrowing first, each once; a model write that also moves another surface in
 * auto asks first (the model switch is the whole Mac's).
 */
export function LaunchEffortControls({lang='ko',request=requestLaunchEffort,requestDesktop=requestDesktopEffort,requestModel=requestModelAuto,requestRaise,windows=isWindowsClient()}: {
  lang?: Lang; request?: LaunchEffortRequest; requestDesktop?: DesktopEffortRequest; requestModel?: ModelAutoRequest;
  /**
   * 「더 올리기」 (Workroom CLI sessions only — the desktop surface and external CLIs are not covered). Left out, it asks this
   * host only when the mode request is the host's own too; an embedder that supplies its own mode request gets no control.
   */
  requestRaise?: LaunchEffortRaiseRequest; windows?: boolean;
}) {
  const pending=useRef(false);
  const raise=useEffortRaise(requestRaise??(request===requestLaunchEffort?requestLaunchEffortRaise:NO_EFFORT_RAISE),pending);
  const cli=useSurfaceMode(request,pending);
  const desktop=useSurfaceMode(requestDesktop,pending);
  const model=useModelSwitch(requestModel,pending);
  const [busy,setBusy]=useState(false);
  const [confirm,setConfirm]=useState<{surface:AutoChangeSurface;scope:AutoChangeScope;writes:AutoChangeWrite[];others:AutoChangeSurface[]}|null>(null);
  const [writeError,setWriteError]=useState<{surface:AutoChangeSurface;message:string}|null>(null);
  const surfaces={cli,desktop};

  const scopeOf=(surface:AutoChangeSurface):AutoChangeScope|null=>{
    const {mode,unreadable}=surfaces[surface].state;
    if(mode===null&&!unreadable)return null;
    if(!unreadable&&mode==='auto'&&model.mode===null)return null;
    return readAutoChangeScope({mode,modeUnreadable:unreadable,modelAuto:model.mode}).scope;
  };

  const apply=async(surface:AutoChangeSurface,writes:AutoChangeWrite[])=>{
    pending.current=true;setBusy(true);setWriteError(null);setConfirm(null);
    let modeChanged=false,modelChanged=false;
    try{
      await applyAutoChangeScope(writes,{
        mode:async(target,mode)=>{
          const observed=reading(await (target==='cli'?request:requestDesktop)(mode));
          surfaces[target].set({mode:observed.mode,unreadable:observed.unreadable,error:''});modeChanged=true;
          return observed.mode;
        },
        model:async mode=>{const observed=await requestModel(mode);model.set(observed);modelChanged=true;return observed;},
      });
    }catch(e){
      setWriteError({surface,message:e instanceof Error?e.message:String(e)});
    }finally{
      pending.current=false;setBusy(false);
      if(modeChanged)window.dispatchEvent(new Event(EFFORT_MODE_CHANGED));
      if(modelChanged)window.dispatchEvent(new Event(MODEL_AUTO_CHANGED));
    }
  };

  const choose=(surface:AutoChangeSurface,next:AutoChangeScope)=>{
    if(pending.current||busy)return;
    const {mode,unreadable}=surfaces[surface].state;
    if(mode===null&&!unreadable)return;
    const writes=autoChangeScopeWrites(surface,{mode:mode??undefined,unreadable,modelAuto:model.mode??undefined},next);
    if(!writes.length){setConfirm(null);return;}
    const others=autoChangeScopeOtherSurfaces(surface,writes,{cli:{mode:cli.state.mode,unreadable:cli.state.unreadable},desktop:{mode:desktop.state.mode,unreadable:desktop.state.unreadable}});
    if(others.length){setConfirm({surface,scope:next,writes,others});return;}
    void apply(surface,writes);
  };

  const section=(surface:AutoChangeSurface,children:ReactNode)=>{
    const title=t(lang,SURFACE_TITLE[surface]),state=surfaces[surface].state,scope=scopeOf(surface);
    const loading=state.mode===null&&!state.unreadable&&!state.error;
    const error=writeError?.surface===surface?writeError.message:state.error||(state.mode==='auto'&&model.error?model.error:'');
    const ask=confirm?.surface===surface?confirm:null;
    const otherScope:AutoChangeScope|null=ask?(ask.writes.some(w=>w.kind==='model'&&w.mode==='on')?'model-effort':'effort'):null;
    return <section data-testid={surface==='desktop'?'desktop-effort-controls':undefined}
      style={{border:'1px solid var(--border-subtle)',borderRadius:8,padding:'8px 10px',minWidth:0}}>
      <div className="workspace-tools-section" style={{padding:'0 0 6px'}}>{title}</div>
      <div role="group" aria-label={title} aria-busy={loading||busy} style={{display:'flex',gap:6,flexWrap:'wrap'}}>
        {SCOPES.map(value=><button type="button" key={value} aria-pressed={scope===value}
          aria-label={surface==='cli'&&value==='effort'?t(lang,'automaticEffort'):undefined}
          data-testid={testId(surface,value)}
          disabled={(state.mode===null&&!state.unreadable)||busy}
          onClick={()=>choose(surface,value)}
          style={{padding:'6px 9px',fontSize:12,borderRadius:6,border:'1px solid',fontFamily:'inherit',
            borderColor:scope===value?'var(--violet)':'var(--border-subtle)',background:scope===value?'var(--bg-purple)':'transparent',color:'var(--text-primary)'}}>
          {t(lang,SCOPE_LABELS[value])}
        </button>)}
      </div>
      {state.unreadable&&<p style={HELP_STYLE} data-testid={(surface==='cli'?'launch':'desktop')+'-effort-unreadable'}>{t(lang,'scopeUnreadable')}</p>}
      {surface==='desktop'&&state.mode==='auto'&&!state.unreadable&&state.blocked&&<DesktopEffortBlockedChip lang={lang} blocked={state.blocked}/>}
      {ask&&otherScope&&<div role="alertdialog" aria-label={t(lang,'scopeModelEffort')} data-testid={(surface==='cli'?'launch':'desktop')+'-effort-scope-confirm-box'}
        style={{...HELP_STYLE,border:'1px solid var(--border-subtle)',borderRadius:6,padding:'6px 8px',color:'var(--text-primary)'}}>
        <p style={{margin:0}}>{t(lang,'scopeOtherSurfaceConfirm',{surfaces:ask.others.map(other=>t(lang,SURFACE_TITLE[other])).join(', '),scope:t(lang,otherScope==='model-effort'?'scopeModelEffort':SCOPE_LABELS[otherScope])})}</p>
        <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:6}}>
          <button type="button" data-testid={(surface==='cli'?'launch':'desktop')+'-effort-scope-confirm'} onClick={()=>void apply(ask.surface,ask.writes)}>{t(lang,'scopeConfirmChange')}</button>
          <button type="button" data-testid={(surface==='cli'?'launch':'desktop')+'-effort-scope-cancel'} onClick={()=>setConfirm(null)}>{t(lang,'cancel')}</button>
        </div>
      </div>}
      {children}
      {loading&&<p role="status" style={HELP_STYLE}>{t(lang,'loadingSettings')}</p>}
      {error&&<div role="alert" style={{...HELP_STYLE,color:'var(--ink-fbbf24)'}}>{error} <button type="button" onClick={()=>{setWriteError(null);void surfaces[surface].read();void model.read();}}>{t(lang,'checkAgain')}</button></div>}
    </section>;
  };

  return <div className="launch-effort-controls" data-testid="launch-effort-controls"
    style={{whiteSpace:'normal',overflowWrap:'anywhere',minWidth:0,width:'100%',display:'grid',gap:10}}>
    {section('cli',<>
      {raise.state.reading&&<>
        <label data-testid="launch-effort-raise-row" style={{display:'flex',alignItems:'flex-start',gap:8,marginTop:8,fontSize:12,color:'var(--text-primary)',cursor:'pointer'}}>
          <input type="checkbox" data-testid="launch-effort-raise" checked={raise.state.reading.mode==='on'}
            disabled={busy||raise.state.busy||cli.state.mode===null||cli.state.mode==='off'}
            onChange={event=>void raise.change(event.target.checked?'on':'off')} style={{flex:'0 0 auto',margin:'1px 0 0'}}/>
          <span>{t(lang,'effortRaiseLabel')}</span>
        </label>
        <p style={HELP_STYLE} data-testid="launch-effort-raise-help">{t(lang,'effortRaiseHelp')}</p>
        {raise.state.reading.unreadable&&<p style={HELP_STYLE} role="status" data-testid="launch-effort-raise-unreadable">{t(lang,'effortRaiseUnreadable')}</p>}
        {raise.state.error&&<p role="alert" style={{...HELP_STYLE,color:'var(--ink-fbbf24)'}} data-testid="launch-effort-raise-error">{raise.state.error}</p>}
      </>}
      <p style={HELP_STYLE}>{t(lang,windows?'effortWorkroomHelpWindows':'effortWorkroomHelp')}</p>
      <details style={HELP_STYLE}>
        <summary style={{cursor:'pointer'}}>{t(lang,'effortCoverageDetails')}</summary>
        <p style={HELP_STYLE} data-testid="launch-effort-external-help">{t(lang,windows?'effortWindowsHelp':'effortMacHelp')}</p>
        <p style={HELP_STYLE} data-testid="launch-effort-remote-help">{t(lang,windows?'effortRemoteWindowsHelp':'effortRemoteMacHelp')}</p>
      </details>
    </>)}
    {section('desktop',<p style={HELP_STYLE} data-testid="desktop-effort-help">{t(lang,windows?'desktopEffortHelpWindows':'desktopEffortHelp')}</p>)}
    <p style={HELP_STYLE} data-testid="auto-change-scope-model-help">{t(lang,'scopeModelWholeMac')}</p>
  </div>;
}
