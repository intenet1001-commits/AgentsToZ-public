import {useCallback, useEffect, useRef, useState, useSyncExternalStore} from 'react';
import {readAppLanguage, subscribeAppLanguage, t, type Lang} from './i18n';
import {terminalLocalRequest} from './aiTerminalClient';
import {MODEL_AUTO_CHANGED, MODEL_AUTO_PATH, normalizeModelAutoView, type ModelAutoMode} from './workroomModelAutoProtocol';

/**
 * 「모델 자동」 (src/workroomModelAutoSetting.ts): this Mac's switch that lets effort auto also move a running session to a
 * sibling model of the same provider. Default OFF — the control says so. This device's app only (no phone wire key).
 */
export type ModelAutoRequest = (mode?: ModelAutoMode) => Promise<ModelAutoMode>;

export const requestModelAuto: ModelAutoRequest = async mode => {
  const view = normalizeModelAutoView(await terminalLocalRequest(MODEL_AUTO_PATH, mode ? {mode} : {}));
  if (!view) throw Error('모델 자동 설정을 확인하지 못했습니다. 실행 호스트를 업데이트하세요.');
  if (mode && view !== mode) throw Error('모델 자동 변경을 확인하지 못했습니다.');
  return view;
};

const HELP_STYLE = {fontSize:11,color:'var(--text-muted)',lineHeight:1.5,margin:'6px 0 0'} as const;

/** The state behind both controls: read on mount, focus and a change elsewhere; a write is sent once, never retried. */
export function useModelAuto(request: ModelAutoRequest = requestModelAuto) {
  const [mode,setMode]=useState<ModelAutoMode|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const revision=useRef(0),pending=useRef(false),mounted=useRef(false);
  const read=useCallback(async()=>{
    if(pending.current)return;
    const stamp=revision.current;
    try{const observed=await request();if(mounted.current&&stamp===revision.current){setMode(observed);setError('');}}
    catch(e){if(mounted.current&&stamp===revision.current)setError(e instanceof Error?e.message:String(e));}
  },[request]);
  useEffect(()=>{
    mounted.current=true;void read();
    const refresh=()=>{if(document.visibilityState!=='hidden')void read();};
    window.addEventListener('focus',refresh);window.addEventListener(MODEL_AUTO_CHANGED,refresh);
    return ()=>{mounted.current=false;revision.current++;window.removeEventListener('focus',refresh);window.removeEventListener(MODEL_AUTO_CHANGED,refresh);};
  },[read]);
  const change=async(next:ModelAutoMode)=>{
    if(pending.current||mode===null||next===mode)return;
    pending.current=true;revision.current++;setBusy(true);setError('');
    try{const observed=await request(next);if(mounted.current){setMode(observed);window.dispatchEvent(new Event(MODEL_AUTO_CHANGED));}}
    catch(e){if(mounted.current)setError(e instanceof Error?e.message:String(e));}
    finally{pending.current=false;if(mounted.current)setBusy(false);}
  };
  return {mode,busy,error,read,change};
}

/** Beside the launch effort controls (the main window's tools). */
export function ModelAutoControl({lang='ko',request=requestModelAuto}:{lang?:Lang;request?:ModelAutoRequest}) {
  const {mode,busy,error,read,change}=useModelAuto(request);
  const title=t(lang,'modelAutoTitle');
  return <section data-testid="model-auto-controls" style={{border:'1px solid var(--border-subtle)',borderRadius:8,padding:'8px 10px',minWidth:0}}>
    <div className="workspace-tools-section" style={{padding:'0 0 6px'}}>{title}</div>
    <div role="group" aria-label={title} aria-busy={mode===null&&!error||busy} style={{display:'flex',gap:6,flexWrap:'wrap'}}>
      {(['off','on'] as const).map(value=><button type="button" key={value} aria-pressed={mode===value} data-testid={'model-auto-'+value}
        disabled={mode===null||busy} onClick={()=>void change(value)}
        style={{padding:'6px 9px',fontSize:12,borderRadius:6,border:'1px solid',fontFamily:'inherit',
          borderColor:mode===value?'var(--violet)':'var(--border-subtle)',background:mode===value?'var(--bg-purple)':'transparent',color:'var(--text-primary)'}}>
        {t(lang,value==='off'?'modelAutoOff':'modelAutoOn')}
      </button>)}
    </div>
    <p style={HELP_STYLE} data-testid="model-auto-help">{t(lang,'modelAutoHelp')}</p>
    {mode===null&&!error&&<p role="status" style={HELP_STYLE}>{t(lang,'loadingSettings')}</p>}
    {error&&<div role="alert" style={{...HELP_STYLE,color:'var(--ink-fbbf24)'}}>{error} <button type="button" onClick={()=>void read()}>{t(lang,'checkAgain')}</button></div>}
  </section>;
}

/** The same switch in the Workroom settings menu of this Mac's own windows (not on a phone: no wire key). */
export function WorkroomModelAutoOption({request=requestModelAuto,lang}:{request?:ModelAutoRequest;lang?:Lang}) {
  const {mode,busy,error,change}=useModelAuto(request);
  const appLang=useSyncExternalStore(subscribeAppLanguage,readAppLanguage,readAppLanguage);
  const shown=lang??appLang;
  if(mode===null&&!error)return null;
  return <div className="ai-terminal-effort-option" data-testid="workroom-model-auto">
    <label><input type="checkbox" data-testid="workroom-model-auto-toggle" checked={mode==='on'} disabled={mode===null||busy}
      onChange={event=>void change(event.target.checked?'on':'off')}/> {t(shown,'modelAutoWorkroomLabel')}</label>
    <p className="ai-terminal-hint">{t(shown,'modelAutoWorkroomHelp')}</p>
    {error&&<p className="ai-terminal-error" role="alert">{error}</p>}
  </div>;
}
