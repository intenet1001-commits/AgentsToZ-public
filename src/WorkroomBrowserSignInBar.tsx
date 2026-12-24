import {invoke,isTauri} from '@tauri-apps/api/core';
import {KeyRound} from 'lucide-react';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {BrowserWorkspace,WorkroomBrowserRequest,WorkroomBrowserResult} from './workroomBrowserProtocol';
import {SIGN_IN_RELEASE_LIMIT_MS,SIGN_IN_RELEASE_POLL_MS,runSignInFill,signInCopy,signInNativeCode,signInOffered,signInRetryOffered,type SignInCopyKey,type SignInFilled} from './workroomBrowserSignIn';
import './WorkroomBrowserSignInBar.css';

type Request=(request:WorkroomBrowserRequest)=>Promise<WorkroomBrowserResult>;
type Native=(sessionId:string,operation:string)=>Promise<unknown>;
type Phase={kind:'idle'}|{kind:'filling'}|{kind:'filled';account:string;giveBack:boolean}|{kind:'returning';account:string}|{kind:'done';key:SignInCopyKey;account?:string;tone:'info'|'warn'};

/**
 * The bar's saved-login sign-in (2026-12-01). Shown while an AI waits at a sign-in page this Mac allows (route saved-login),
 * and while the person is doing that sign-in. The fill itself is native: this component never sees a username or password,
 * only the site and the masked account label native answers with.
 */
export function WorkroomBrowserSignInBar({lang,sessionId,workspace,request,apply,native,nativeInvoke=invoke}:{lang:string;sessionId:string;workspace:BrowserWorkspace;request:Request;apply:(w:BrowserWorkspace)=>void;
 native:Native;nativeInvoke?:typeof invoke}){
 const [giveBack,setGiveBack]=useState(false),[phase,setPhase]=useState<Phase>({kind:'idle'}),alive=useRef(true),run=useRef(0);
 const offered=signInOffered(workspace),hold=workspace.owner==='human'?workspace.signIn:undefined;
 const waitAt=workspace.waiting?.at;
 // Reset before the new wait can receive its first checkbox click.
 useLayoutEffect(()=>{setGiveBack(false);},[waitAt]);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;run.current++;};},[]);
 useEffect(()=>{run.current++;setPhase({kind:'idle'});},[workspace.id]);
 const t=(key:SignInCopyKey,account?:string)=>signInCopy(lang,key,{account});
 const fail=(e:unknown)=>{const code=signInNativeCode(e);setPhase({kind:'done',key:`refusal.${code}`,tone:'warn'});};
 /** Ask native until the password fields are empty, then hand the page back. Nothing is resent if a step's outcome is unclear. */
 const giveBackWhenClear=async(id:number,tab:string,account:string)=>{
  setPhase({kind:'returning',account});
  const until=Date.now()+SIGN_IN_RELEASE_LIMIT_MS;
  for(;;){
   if(!alive.current||run.current!==id)return;
   let released=false;
   try{released=(await nativeInvoke<string>('release_workroom_browser_sign_in',{sessionId,tab}))==='released';}
   catch(e){const code=signInNativeCode(e);if(code==='not-protected')released=true;else if(!['held','loading'].includes(code)){fail(e);return;}}
   if(released)break;
   if(Date.now()>=until){setPhase({kind:'done',key:'stillHeld',tone:'warn'});return;}
   await new Promise(resolve=>setTimeout(resolve,SIGN_IN_RELEASE_POLL_MS));
  }
  if(!alive.current||run.current!==id)return;
  try{
   await native(sessionId,'lock');
   const r=await request({operation:'sign-in-return',workspaceId:workspace.id});if(r.workspace)apply(r.workspace);
   if(r.workspace?.owner==='agent'){setPhase({kind:'done',key:'returned',tone:'info'});return;}
  }catch{/* Read the status below. */}
  // As the bar's own handoff: only a fresh status that says the person holds the page unlocks it again.
  try{const s=await request({operation:'status',workspaceId:workspace.id});if(s.workspace){apply(s.workspace);if(s.workspace.owner==='human')await native(sessionId,'unlock');}}catch{/* Stay locked. */}
  if(alive.current&&run.current===id)setPhase({kind:'done',key:'returnFailed',tone:'warn'});
 };
 const fill=async()=>{
  const id=++run.current,workspaceId=workspace.id,current=()=>alive.current&&run.current===id;setPhase({kind:'filling'});
  try{
   const end=await runSignInFill({offered,giveBack,hold,workspaceId,request,apply,unlock:()=>native(sessionId,'unlock'),
    fill:()=>nativeInvoke<SignInFilled>('fill_workroom_browser_sign_in',{sessionId}),current});
   if(!current())return;
   if(end.kind==='stopped')setPhase({kind:'idle'});
   else if(end.kind==='refused')setPhase({kind:'done',key:`refusal.${end.code}`,tone:'warn'});
   else if(end.kind==='unknown')setPhase({kind:'done',key:'refusal.unknown',tone:'warn'});
   else if(end.kind==='unrecorded')setPhase({kind:'done',key:'filledUnrecorded',account:end.account,tone:'warn'});
   else if(end.giveBack)void giveBackWhenClear(id,end.filled.tab,end.filled.account);
   else setPhase({kind:'filled',account:end.filled.account,giveBack:false});
  }catch(e){if(current())fail(e);}
 };
 if(!isTauri()&&nativeInvoke===invoke)return null;
 const retry=signInRetryOffered(workspace.id,hold)&&phase.kind!=='filling';
 if(!offered&&!hold&&phase.kind!=='done')return null;
 const busy=phase.kind==='filling'||phase.kind==='returning';
 return <div className="wb-signin" role="group" aria-label={t('fill')} data-testid="workroom-browser-sign-in">
  {(offered||retry)&&<div className="wb-signin-row">
   <button type="button" className="wb-control-btn" data-variant="ai" disabled={busy} aria-busy={busy} data-testid="workroom-browser-sign-in-fill" onClick={()=>void fill()}>
    <KeyRound size={14} aria-hidden="true"/>{t('fill')}</button>
   {offered&&<label className="wb-signin-give-back"><input type="checkbox" checked={giveBack} disabled={busy} data-testid="workroom-browser-sign-in-give-back" onChange={event=>setGiveBack(event.target.checked)}/>{t('giveBack')}</label>}
  </div>}
  {offered&&giveBack&&<p className="wb-signin-note">{t('giveBackHint')}</p>}
  <p className="wb-signin-status" role="status" data-tone={phase.kind==='done'?phase.tone:'info'}>
   {phase.kind==='filling'?<>{t('authenticating')} {t('focusField')}</>
    :phase.kind==='filled'?t('filledKeep',phase.account)
    :phase.kind==='returning'?<>{t('filled',phase.account)} {t('waitingSubmit')}</>
    :phase.kind==='done'?t(phase.key,phase.account)
    // r10: after a remount (or a give-back that stopped waiting) the filled page still says how it goes to the AI.
    :hold?.filled?t('filledKeep',hold.filled.account):''}
  </p>
 </div>;
}

/** This Mac's choice, in the browser keychain screen. Off until the person turns it on; the native command writes the file. */
export function WorkroomSignInSetting({lang}:{lang:string}){
 const [enabled,setEnabled]=useState<boolean|null>(null),[failed,setFailed]=useState(false);
 useEffect(()=>{if(!isTauri())return;let alive=true;invoke<boolean>('workroom_browser_sign_in_setting',{}).then(v=>{if(alive)setEnabled(v===true);},()=>{if(alive)setEnabled(false);});return()=>{alive=false;};},[]);
 if(!isTauri())return null;
 const change=async(next:boolean)=>{setFailed(false);try{setEnabled(await invoke<boolean>('workroom_browser_sign_in_setting',{enabled:next}));}catch{setFailed(true);}};
 return <label className="wb-signin-setting" data-testid="workroom-sign-in-setting">
  <input type="checkbox" checked={enabled===true} disabled={enabled===null} onChange={event=>void change(event.target.checked)}/>
  <span><strong>{signInCopy(lang,'settingTitle')}</strong><span className="wb-signin-note">{signInCopy(lang,'settingBody')}</span>
   {failed&&<span role="alert">{signInCopy(lang,'refusal.unavailable')}</span>}</span>
 </label>;
}
