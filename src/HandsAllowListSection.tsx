import {useCallback,useEffect,useRef,useState} from 'react';
import {appLocale,handsAllowCopy} from './i18n';
import {useAppLanguage} from './useAppLanguage';
import type {ComputerUseManagementRequester} from './computerUseManagement';

type Press={id:string;app:string;bundleId:string;role:string;label:string;dialog:boolean};
type Entry=Press&{createdAt:number;expiresAt:number|null};
type Skip={at:number;app:string;label:string;reason:string};
type Status={available:boolean;unreadable:boolean;entries:Entry[];confirmations:(Press&{at:number})[];skips:Skip[];days:number[];defaultDays:number};
const button='min-h-11 rounded-xl border border-[var(--line)] px-4 py-2 text-sm disabled:opacity-50';
const field='min-h-11 rounded-xl border border-[var(--line)] bg-[var(--bg-input)] px-2 py-2 text-sm';
const fill=(text:string,values:Record<string,string|number>)=>text.replace(/\{(\w+)\}/g,(token,name)=>Object.hasOwn(values,name)?String(values[name]):token);

/**
 * The person's Hands 「다시 묻지 마」 list (src/handsAllowList.ts) in the Computer Use panel. Only here, by the person's click, is
 * a press they said yes to in a call remembered: the panel's management route is the app's own, and no AI tool reaches it.
 */
export function HandsAllowListSection({request}:{request:ComputerUseManagementRequester}){
  const [lang]=useAppLanguage(),copy=handsAllowCopy(lang);
  const [status,setStatus]=useState<Status|null>(null),[days,setDays]=useState<Record<string,string>>({}),[busy,setBusy]=useState(false),[said,setSaid]=useState('');
  const alive=useRef(true);
  const load=useCallback(async()=>{
    try{
      const r=await request({operation:'hands-allow-status'}) as Record<string,any>,list=(v:unknown)=>Array.isArray(v)?v:[];
      if(alive.current)setStatus({available:r.available===true,unreadable:r.unreadable===true,entries:list(r.entries),confirmations:list(r.confirmations),skips:list(r.skips),
        days:list(r.days).filter((n:unknown)=>Number.isInteger(n)),defaultDays:Number.isInteger(r.defaultDays)?r.defaultDays:30});
    }catch{if(alive.current)setStatus(null);}
  },[request]);
  useEffect(()=>{alive.current=true;void load();const timer=setInterval(()=>void load(),5000);return()=>{alive.current=false;clearInterval(timer);};},[load]);
  const act=async(change:()=>Promise<unknown>,done:string)=>{
    if(busy)return;setBusy(true);setSaid('');
    try{await change();if(alive.current)setSaid(done);}catch(error){if(alive.current)setSaid(error instanceof Error&&error.message?error.message:copy.failed);}
    finally{if(alive.current)setBusy(false);await load();}
  };
  // A device without Hands steps (no Mac app host) has nothing to show here.
  if(!status?.available)return null;
  const date=(at:number)=>new Date(at).toLocaleDateString(appLocale(lang));
  const name=(p:{app:string;label:string;dialog?:boolean})=>`${p.app} · 「${p.label}」${p.dialog?` · ${copy.inDialog}`:''}`;
  return <section className="mt-5 rounded-xl border border-[var(--line)] p-3" aria-labelledby="hands-allow-title" data-testid="hands-allow-list">
    <h3 id="hands-allow-title" className="font-semibold">{copy.title}</h3>
    <p className="mt-1 text-sm text-[var(--text-muted)]">{copy.hint}</p>
    <p className="mt-1 text-xs text-[var(--text-muted)]">{copy.never}</p>
    {status.unreadable&&<p role="alert" className="mt-2 text-sm">{copy.unreadable}</p>}
    {said&&<p role="status" className="mt-2 text-sm">{said}</p>}
    <>
      <h4 className="mt-3 text-sm font-semibold">{copy.recent}</h4>
      <p className="text-xs text-[var(--text-muted)]">{copy.recentHint}</p>
      {status.confirmations.length?<ul className="mt-1 grid gap-2">{status.confirmations.map(c=><li key={c.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="min-w-0 break-words">{name(c)}</span>
        <span className="flex items-center gap-2">
          <select aria-label={copy.period} className={field} value={days[c.id]??String(status.defaultDays)} onChange={e=>setDays(old=>({...old,[c.id]:e.target.value}))}>
            {status.days.map(n=><option key={n} value={String(n)}>{fill(copy.days,{n})}</option>)}<option value="none">{copy.noExpiry}</option>
          </select>
          <button type="button" className={button} disabled={busy||status.unreadable} onClick={()=>void act(()=>{const chosen=days[c.id]??String(status.defaultDays);return request({operation:'hands-allow-add',confirmationId:c.id,days:chosen==='none'?null:Number(chosen)});},copy.added)}>{copy.remember}</button>
        </span></li>)}</ul>:<p className="mt-1 text-sm text-[var(--text-muted)]">{copy.recentEmpty}</p>}
      <h4 className="mt-3 text-sm font-semibold">{copy.entries}</h4>
      {status.entries.length?<ul className="mt-1 grid gap-2">{status.entries.map(e=><li key={e.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="min-w-0 break-words">{name(e)} · {e.expiresAt===null?copy.noExpiry:fill(copy.until,{date:date(e.expiresAt)})}</span>
        <button type="button" className={button} disabled={busy||status.unreadable} onClick={()=>void act(()=>request({operation:'hands-allow-remove',id:e.id}),copy.removed)}>{copy.remove}</button></li>)}</ul>
        :<p className="mt-1 text-sm text-[var(--text-muted)]">{copy.entriesEmpty}</p>}
      <details className="mt-3"><summary className="min-h-11 cursor-pointer text-sm">{copy.skips}</summary>
        {status.skips.length?<ul className="mt-1 grid gap-1 text-xs text-[var(--text-muted)]">{status.skips.map((s,i)=>{
          const kind=s.reason.startsWith('verified:')?s.reason.slice('verified:'.length):'';
          const why=kind?`${copy.reasonVerified} · ${copy.kinds[kind as keyof typeof copy.kinds]??kind}`:copy.reasonAllow;
          return <li key={s.at+'/'+i} className="break-words">{new Date(s.at).toLocaleTimeString(appLocale(lang))} · {s.app} · 「{s.label}」 · {why}</li>;})}</ul>
          :<p className="mt-1 text-sm text-[var(--text-muted)]">{copy.skipsEmpty}</p>}
      </details>
    </>
  </section>;
}
