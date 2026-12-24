import {Fragment,useEffect,useRef,useState} from 'react';
import {terminalLocalRequest} from './aiTerminalClient';
import {HELPDESK_PATH} from './helpdeskKnowledge';
import type {CloudAccount,CloudOrganization,CloudView} from './onboardingCloudHost';
import type {PlatformCliAccount} from './platformCliProtocol';
import {openPreferredBrowser} from './openPreferredBrowser';
import {appLocale,deviceSyncCopy,fillDeviceSync,type Lang} from './i18n';
const button='helpdesk-button';
const PROJECTS_URL='https://supabase.com/dashboard/projects',ORGANIZATIONS_URL='https://supabase.com/dashboard/organizations';
const createStages=['creating','waiting','schema','verifying','saving','ready'] as const;
const joinStages=['verifying','saving','ready'] as const;

/** Contract 1 (docs/plans/device-sync-migration-2026-12-18/EXECUTION.md): one project `cloud-discover` reports. */
export interface CloudCandidateView {
  ref:string;name:string;region:string|null;status:'active'|'paused'|'other';createdAt:string|null;
  deviceCount:number|null;lastActivityAt:string|null;joinable:boolean;reason?:'paused'|'schema-incomplete'|'unreadable';
}
interface UncheckedView {name:string;paused:boolean}
type Discovery={state:'idle'}|{state:'loading'}|{state:'failed'}|{state:'ready';candidates:CloudCandidateView[];unchecked:UncheckedView[]};
/** Names shown of the projects nobody could look into; the count is always the full one. */
const UNCHECKED_NAMES=8;
/** `mode` arrives with Contract 1; a record written before it is a create job. */
type CloudJobView=NonNullable<CloudView['job']>&{mode?:'create'|'join'};

/**
 * What the account's discovery means for the next click: join what exists, wait for a resting storage, explain one that
 * cannot be joined, or create. An existing storage always wins over creating a second one (PLAN P1-5).
 */
export function cloudDiscoveryOutcome(candidates:readonly CloudCandidateView[]){
  const joinable=candidates.filter(c=>c.joinable),paused=candidates.filter(c=>!c.joinable&&c.reason==='paused');
  const blocked=candidates.filter(c=>!c.joinable&&c.reason!=='paused');
  const kind:'join'|'paused'|'blocked'|'create'=joinable.length?'join':paused.length?'paused':blocked.length?'blocked':'create';
  return {kind,joinable,paused,blocked};
}
/** Projects the search could not look into; a host that does not report them (or a malformed list) counts as none known. */
const uncheckedList=(value:unknown):UncheckedView[]=>Array.isArray(value)?value.flatMap(v=>v&&typeof v==='object'&&typeof v.name==='string'&&v.name?[{name:v.name,paused:v.paused===true}]:[]):[];
const candidateList=(value:unknown):CloudCandidateView[]|null=>Array.isArray(value)&&value.every(c=>c&&typeof c==='object'&&typeof c.ref==='string'&&/^[a-z0-9]{20}$/.test(c.ref)&&typeof c.joinable==='boolean')?value as CloudCandidateView[]:null;

/**
 * Automatic storage for AgentsToZ's own data. Shared by the helpdesk's service accounts and 앱 설정 → 기기·동기화 →
 * 「동기화 시작」: with a signed-in account it first looks for the storage that account already uses (`cloud-discover`,
 * read-only), offers to join it, and only creates new free storage when there is none. Every write carries a fresh
 * requestId and the revision it was decided on; an answer that never came back is read back, never re-sent.
 */
export function OnboardingCloudPanel({accounts,onReady,onOpenExisting,onOpenAdvanced,language='ko'}:{accounts:PlatformCliAccount[];onReady:(jobId:string)=>void;onOpenExisting:()=>void;onOpenAdvanced?:()=>void;language?:Lang}){
  const copy=deviceSyncCopy(language);
  const eligible=accounts.filter(a=>a.provider==='supabase'&&a.state==='ready'&&a.verifiedEmail&&a.source!=='default');
  const [accountId,setAccountId]=useState(eligible.length===1?eligible[0]!.id:'');
  const [view,setView]=useState<CloudView|null>(null),[options,setOptions]=useState<{account:CloudAccount;organizations:CloudOrganization[]}|null>(null),[organizationId,setOrganizationId]=useState('');
  const [optionsRevision,setOptionsRevision]=useState(0),[optionsFailed,setOptionsFailed]=useState(false);
  const [discovery,setDiscovery]=useState<Discovery>({state:'idle'}),[discoveryRevision,setDiscoveryRevision]=useState(0);
  const [chosenRef,setChosenRef]=useState(''),[confirmReset,setConfirmReset]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[unopened,setUnopened]=useState('');
  const generation=useRef(0),discoveryTicket=useRef(0),lock=useRef(false),notified=useRef<string|null>(null);
  const readyCallback=useRef(onReady);readyCallback.current=onReady;
  const read=async()=>{const r=await terminalLocalRequest(HELPDESK_PATH,{operation:'cloud-status'});return r.setup as CloudView;};
  // An account signed in after this panel opened (one eligible account) is picked the same way as at mount.
  const onlyAccount=eligible.length===1?eligible[0]!.id:'';
  useEffect(()=>{if(!accountId&&onlyAccount)setAccountId(onlyAccount);},[accountId,onlyAccount]);
  useEffect(()=>{let current=true;void read().then(v=>{if(current)setView(v);}).catch(()=>{if(current)setError(copy.readFailed);});return()=>{current=false;};},[]);
  const job=view?.job as CloudJobView|null|undefined;
  const searching=!!view&&!job&&!view.configured&&!!accountId;
  // Discovery is read-only; it runs again on 「다시 찾기」, a new account, or after a reset cleared the record.
  useEffect(()=>{
    const ticket=++discoveryTicket.current;setChosenRef('');
    if(!searching){setDiscovery({state:'idle'});return;}
    setDiscovery({state:'loading'});setError('');
    void terminalLocalRequest(HELPDESK_PATH,{operation:'cloud-discover',accountId}).then(r=>{
      if(ticket!==discoveryTicket.current)return;
      const candidates=candidateList(r?.setup?.candidates);
      setDiscovery(candidates?{state:'ready',candidates,unchecked:uncheckedList(r?.setup?.unchecked)}:{state:'failed'});
    }).catch(()=>{if(ticket===discoveryTicket.current)setDiscovery({state:'failed'});});
    return()=>{discoveryTicket.current++;};
  },[searching,accountId,discoveryRevision]);
  const outcome=discovery.state==='ready'?cloudDiscoveryOutcome(discovery.candidates):null;
  const creating=outcome?.kind==='create';
  const noFreeOrganization=!!options&&!options.organizations.some(o=>o.plan==='free');
  const unchecked=discovery.state==='ready'?discovery.unchecked:[];
  // Organizations are asked only once creating is the answer; the single free organization is picked automatically.
  useEffect(()=>{const ticket=++generation.current;setOptions(null);setOrganizationId('');setOptionsFailed(false);if(!accountId||!creating)return;void terminalLocalRequest(HELPDESK_PATH,{operation:'cloud-options',accountId}).then(r=>{if(ticket!==generation.current)return;setOptions(r.setup);const free=r.setup.organizations.filter((o:CloudOrganization)=>o.plan==='free');if(free.length===1)setOrganizationId(free[0].id);}).catch(()=>{if(ticket===generation.current)setOptionsFailed(true);});return()=>{generation.current++;};},[accountId,optionsRevision,creating]);
  useEffect(()=>{if(!view?.job?.active)return;let current=true;const timer=setInterval(()=>{if(!document.hidden)void read().then(v=>{if(current)setView(v);}).catch(()=>{if(current)setError(copy.pollFailed);});},2000);return()=>{current=false;clearInterval(timer);};},[view?.job?.active]);
  useEffect(()=>{if(!view?.connected){notified.current=null;return;}if(view.job?.stage==='ready'&&!view.job.active&&notified.current!==view.job.id){notified.current=view.job.id;readyCallback.current(view.job.id);}},[view?.connected,view?.job?.stage,view?.job?.active,view?.job?.id]);
  const joinable=outcome?.joinable??[];
  const joinRef=joinable.length===1?joinable[0]!.ref:joinable.some(c=>c.ref===chosenRef)?chosenRef:'';
  async function act(kind:'continue'|'create'|'join'|'reset'){
    if(lock.current)return;lock.current=true;setBusy(true);setError('');
    try{
      if(!view)return;
      const requestId=crypto.randomUUID();
      const body=kind==='create'?{operation:'cloud-start',accountId,organizationId,requestId,expectedRevision:view.revision,consent:true}
        :kind==='join'?{operation:'cloud-join',accountId,ref:joinRef,requestId,expectedRevision:view.revision,consent:true}
        :kind==='reset'?{operation:'cloud-reset',requestId,expectedRevision:view.revision}
        :view.job?{operation:'cloud-continue',requestId:view.job.id,expectedRevision:view.revision}:null;
      if(body){const r=await terminalLocalRequest(HELPDESK_PATH,body);setView(r.setup);}else setView(await read());
      if(kind==='reset'){setConfirmReset(false);setDiscoveryRevision(v=>v+1);}
    }catch{setError(copy.actFailed);try{setView(await read());}catch{setView(null);}}
    finally{lock.current=false;setBusy(false);}
  }
  const day=(value:string|null)=>{if(!value)return null;const time=Date.parse(value);return Number.isFinite(time)?new Intl.DateTimeFormat(appLocale(language),{dateStyle:'medium'}).format(time):null;};
  const describe=(c:CloudCandidateView)=>[
    c.deviceCount===null?copy.devicesUnknown:fillDeviceSync(copy.devices,{count:c.deviceCount}),
    day(c.lastActivityAt)?fillDeviceSync(copy.lastUsed,{date:day(c.lastActivityAt)!}):copy.lastUsedUnknown,
    ...(day(c.createdAt)?[fillDeviceSync(copy.created,{date:day(c.createdAt)!})]:[]),
  ].join(' · ');
  // A page that did not open says so next to its own button, with the address to open by hand; the panel can be taller than the window.
  const officialLink=(href:string,label:string)=><a className={button+' inline-flex items-center'} href={href} onClick={e=>{e.preventDefault();setUnopened('');void openPreferredBrowser(href).catch(()=>setUnopened(href));}}>{label}</a>;
  const linkProblem=(...hrefs:string[])=>hrefs.includes(unopened)&&<p role="alert">{copy.openFailed} <span className="break-all select-text">{unopened}</span></p>;
  const pausedUrl=(ref:string)=>`https://supabase.com/dashboard/project/${encodeURIComponent(ref)}`;
  const mode=job?.mode==='join'?'join':'create';
  const stages:readonly string[]=mode==='join'?joinStages:createStages;
  const stepLabel=(stage:string)=>stage==='creating'?copy.stepCreating:stage==='waiting'?copy.stepWaiting:stage==='schema'?copy.stepSchema:stage==='verifying'?(mode==='join'?copy.joinStepVerifying:copy.stepVerifying):stage==='saving'?copy.stepSaving:copy.stepReady;
  const stageIndex=job?stages.indexOf(job.stage):-1;
  return <section aria-label={copy.panelLabel} className="helpdesk-bubble" data-testid="onboarding-cloud-panel">
    <strong>{copy.heading}</strong><p>{copy.intro}</p>
    {!job&&view?.configured?<><p>{copy.configured}</p><button className={button} type="button" onClick={onOpenExisting}>{copy.configuredOpen}</button></>:!job&&<>
      {eligible.length===1&&accountId===eligible[0]!.id?<p>{fillDeviceSync(copy.accountOne,{email:eligible[0]!.verifiedEmail!})}</p>
        :<label className="block text-sm">{copy.account}<select className="min-h-11 w-full bg-[var(--bg-input)] p-2" aria-label={copy.account} value={accountId} disabled={busy} onChange={e=>setAccountId(e.target.value)}><option value="">{copy.accountPlaceholder}</option>{eligible.map(a=><option value={a.id} key={a.id}>{a.verifiedEmail}</option>)}</select></label>}
      {discovery.state==='loading'&&<p role="status">{copy.discovering}</p>}
      {discovery.state==='failed'&&<p role="alert">{copy.discoverFailed}</p>}
      {outcome?.kind==='join'&&<div data-testid="onboarding-cloud-join">
        <p>{joinable.length===1?copy.foundOne:fillDeviceSync(copy.foundMany,{count:joinable.length})}</p>
        {joinable.length===1?<p className="text-sm">{describe(joinable[0]!)}</p>
          :<fieldset className="space-y-1"><legend className="text-sm">{copy.candidates}</legend>{joinable.map(c=><label key={c.ref} className="flex min-h-11 items-center gap-2 text-sm">
            <input type="radio" name="onboarding-cloud-candidate" value={c.ref} checked={joinRef===c.ref} disabled={busy} onChange={()=>setChosenRef(c.ref)}/>
            <span>{describe(c)}</span></label>)}</fieldset>}
        <p className="text-sm">{copy.joinHelp}</p>
        <button type="button" className={button+' helpdesk-primary'} disabled={busy||!view||!joinRef} onClick={()=>void act('join')}>{copy.join}</button>
      </div>}
      {outcome?.kind==='paused'&&<div data-testid="onboarding-cloud-paused" role="status">
        <p><strong>{copy.pausedTitle}</strong></p><p>{copy.pausedHelp}</p>
        <div className="flex flex-wrap gap-2">{outcome.paused.map((c,i)=><Fragment key={c.ref}>{officialLink(pausedUrl(c.ref),copy.pausedOpen+(outcome.paused.length>1?` ${i+1}`:''))}</Fragment>)}</div>
        {linkProblem(...outcome.paused.map(c=>pausedUrl(c.ref)))}
      </div>}
      {outcome?.kind==='blocked'&&<div data-testid="onboarding-cloud-blocked" role="status">
        <p><strong>{copy.blockedTitle}</strong></p><p>{copy.blockedHelp}</p>
        <button type="button" className={button} onClick={onOpenAdvanced??onOpenExisting}>{copy.openAdvancedSetup}</button>
      </div>}
      {(discovery.state==='failed'||outcome&&outcome.kind!=='create')&&<button type="button" className={button} disabled={busy} onClick={()=>setDiscoveryRevision(v=>v+1)}>{copy.searchAgain}</button>}
      {creating&&<div data-testid="onboarding-cloud-create">
        {unchecked.length
          ?<div role="status" data-testid="onboarding-cloud-unchecked"><p><strong>{fillDeviceSync(copy.uncheckedTitle,{count:unchecked.length})}</strong></p>
            <p>{unchecked.slice(0,UNCHECKED_NAMES).map(p=>p.name).join(', ')}{unchecked.length>UNCHECKED_NAMES?' …':''}</p><p className="text-sm">{copy.uncheckedHelp}</p>
            {/* Looking again is the safe answer here, so it is the one highlighted button; creating stays available below. */}
            <div className="flex flex-wrap gap-2">
              {unchecked.some(p=>p.paused)&&officialLink(PROJECTS_URL,copy.pausedOpen)}
              <button type="button" className={button+' helpdesk-primary'} disabled={busy} onClick={()=>setDiscoveryRevision(v=>v+1)}>{copy.searchAgain}</button>
            </div>{linkProblem(PROJECTS_URL)}</div>
          :<p><strong>{copy.noneTitle}</strong></p>}
        {options&&options.organizations.filter(o=>o.plan==='free').length>1&&<label className="block text-sm">{copy.organization}<select className="min-h-11 w-full bg-[var(--bg-input)] p-2" aria-label={copy.organization} value={organizationId} disabled={busy} onChange={e=>setOrganizationId(e.target.value)}><option value="">{copy.organizationPlaceholder}</option>{options.organizations.filter(o=>o.plan==='free').map(o=><option value={o.id} key={o.id}>{o.name} · Free</option>)}</select></label>}
        {noFreeOrganization&&<p>{copy.organizationNone}</p>}
        {optionsFailed&&<p role="alert">{copy.organizationFailed}</p>}
        {(optionsFailed||options&&!organizationId)&&<div className="flex flex-wrap gap-2">
          {noFreeOrganization&&officialLink(ORGANIZATIONS_URL,copy.organizationOpen)}
          <button type="button" className={button} disabled={busy||!accountId} onClick={()=>setOptionsRevision(v=>v+1)}>{copy.organizationRecheck}</button>
        </div>}
        {noFreeOrganization&&linkProblem(ORGANIZATIONS_URL)}
        <p>{copy.createHelp}</p><p className="text-sm">{copy.sameAccountCaution}</p>
        <button type="button" className={button+(unchecked.length?'':' helpdesk-primary')} disabled={busy||!view||!options||!organizationId} onClick={()=>void act('create')}>{copy.create}</button>
      </div>}
    </>}
    {job&&<><p>{job.account?.email} · {job.organization?.name} · {job.name}</p><ol aria-label={copy.progress} className="space-y-2 py-3">{stages.map((stage,i)=><li key={stage} aria-current={i===stageIndex?'step':undefined}>{i<stageIndex||job.stage==='ready'?'✓':i===stageIndex?'●':'○'} {stepLabel(stage)}{i===stageIndex&&job.active?' · '+copy.inProgress:''}</li>)}</ol><p role="status">{job.message}</p>
      {!job.active&&job.stage!=='ready'&&<div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={busy} onClick={()=>void act('continue')}>{copy.continue}</button>
        {!confirmReset&&<button type="button" className={button} disabled={busy} onClick={()=>setConfirmReset(true)}>{copy.reset}</button>}
      </div>}
      {confirmReset&&!job.active&&job.stage!=='ready'&&<div role="group" aria-label={copy.reset} data-testid="onboarding-cloud-reset-confirm">
        <p>{copy.resetConfirm}</p>
        <button type="button" className={button} disabled={busy} onClick={()=>void act('reset')}>{copy.resetYes}</button>
        <button type="button" className={button} disabled={busy} onClick={()=>setConfirmReset(false)}>{copy.resetNo}</button>
      </div>}
    </>}
    <button type="button" className={button} disabled={busy} onClick={()=>{setError('');void read().then(setView).catch(()=>setError(copy.sameFailed));}}>{copy.checkSame}</button>
    {error&&<p role="alert">{error}</p>}
  </section>;
}
