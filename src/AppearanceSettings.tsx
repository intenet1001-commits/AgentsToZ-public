import {DeviceSyncHub,type DeviceSyncBackupTab,type DeviceSyncSetupPage} from './DeviceSyncHub';
import {PlatformCliSettings} from './PlatformCliSettings';
import {MacCliAccountSwitcher} from './PlatformAccountSwitcher';
import {AiLoginAccountsSettings} from './AiLoginAccounts';
import {MailAccountsPanel} from './MailAccountsPanel';
import {BrowserHubAccess} from './BrowserHubAccess';
import {AccountSetsSettings} from './AccountSets';
import {WorkroomDefaultAgentSetting} from './WorkroomDefaultAgentSetting';
import {UserMcpSettings} from './UserMcpSettings';
import {JevCredentialSettings} from './JevCredentialSettings';
import {TavilyCredentialSettings} from './TavilyCredentialSettings';
import {AuthorizationStatusPanel} from './AuthorizationStatusPanel';
import {WorkroomBrowserPlacementSetting} from './WorkroomBrowserPlacementSetting';
import {AppLanguagePicker} from './useAppLanguage';
import {appSettingsCopy,isAppLanguagePersisted,subscribeAppLanguage,t,type Lang} from './i18n';
import {BROWSER_PREFERENCE_KEY,readPreferredBrowser,savePreferredBrowser,type PreferredBrowser} from './browserPreference';
import {isDeployedWeb,isTauri} from './lib/env';
import {useEffect,useRef,useState,useSyncExternalStore,type KeyboardEvent,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Settings,X} from 'lucide-react';
import {applyAppTheme,APP_THEME_STORAGE_KEY,normalizeAppTheme,readAppTheme,saveAppTheme} from './appAppearance';

import {DeviceNotifySettings} from './DeviceNotifySettings';
import {deviceNotifyLocal} from './deviceNotifyLocal';
const SECTIONS=['general','ai','notifications','accounts','data'] as const;
const MAC_SECTIONS=['general','ai','notifications','accounts','authorization','data'] as const;
type Section=typeof MAC_SECTIONS[number];
/** Opens 앱 설정 on one tab; a new `nonce` opens it again. */
export interface AppSettingsReveal {section:Section;nonce:number}
const select='max-w-full rounded-lg border border-[var(--line)] bg-[var(--bg-input)] px-3 py-2 text-sm';
const tabId=(section:Section)=>`app-settings-tab-${section}`;
const panelId=(section:Section)=>`app-settings-${section}`;

type ProjectChoice={id:string;name:string};
type ProjectAccountResult='unavailable'|'editing'|void;
type ProjectAccountNavigation=(id:string,signal:AbortSignal)=>Promise<ProjectAccountResult>;

/** Keep drafts and login progress after the first visit, until the dialog closes. */
function AccountDetails({title,children}:{title:string;children:ReactNode}){
  const [visited,setVisited]=useState(false);
  return <details className="workspace-settings-account-details" onToggle={event=>{if(event.currentTarget.open)setVisited(true);}}>
    <summary>{title}</summary>
    {visited&&<div className="workspace-settings-account-body">{children}</div>}
  </details>;
}

function AccountsSettings({language,projects,accountProjects,onOpenProjectAccounts,onOpenExternalMcp}:{
  language:Lang;projects:ProjectChoice[];accountProjects:ProjectChoice[];onOpenProjectAccounts?:(id:string)=>Promise<ProjectAccountResult>;
  onOpenExternalMcp?:()=>void;
}){
  const [accountsApplied,setAccountsApplied]=useState(0);
  const [accountsChanged,setAccountsChanged]=useState(0);
  const [projectId,setProjectId]=useState('');
  const [navigationError,setNavigationError]=useState('');
  const [navigating,setNavigating]=useState(false);
  const copy=appSettingsCopy(language);
  const changed=()=>setAccountsChanged(n=>n+1);
  // Only a service-account change (switched, removed, a set applied) reloads the panel below the switcher: a reload clears its token form.
  const [servicesChanged,setServicesChanged]=useState(0);
  const selected=accountProjects.find(project=>project.id===projectId);
  const projectPicker=onOpenProjectAccounts&&<form className="space-y-2 rounded-lg border border-[var(--line)] p-3" onSubmit={async event=>{
      event.preventDefault();
      if(!selected||navigating)return;
      setNavigationError('');
      setNavigating(true);
      try{
        const result=await onOpenProjectAccounts(selected.id);
        setNavigationError(result==='unavailable'?copy.projectAccountsUnavailable:result==='editing'?copy.projectAccountsEditing:'');
      }finally{setNavigating(false);}
    }}>
      <div className="text-sm font-semibold">{accountProjects.length>0?<label htmlFor="project-ai-account-landing">{copy.projectAiAccounts}</label>:copy.projectAiAccounts}</div>
      {accountProjects.length>0?<div className="flex flex-wrap gap-2">
        <select id="project-ai-account-landing" data-testid="app-settings-project-ai-picker" className={`min-h-11 min-w-0 flex-auto ${select}`}
          disabled={navigating} value={selected?.id??''} onChange={event=>{setProjectId(event.currentTarget.value);setNavigationError('');}}>
          <option value="" disabled>{t(language,'chooseProject')}</option>
          {accountProjects.map(project=><option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
        <button type="submit" data-testid="app-settings-open-project-ai-accounts" className={`min-h-11 disabled:opacity-50 ${select}`} disabled={!selected||navigating}>{copy.openProjectAccounts}</button>
      </div>:<p className="text-xs text-[var(--ink-3)]">{t(language,'noProjects')}</p>}
      {(navigationError||navigating)&&<p role="status" className="text-xs text-[var(--ink-3)]">{navigating?t(language,'loading'):navigationError}</p>}
    </form>;
  return <>
    <AccountDetails title={language==='ko'?'웹사이트 로그인':'Website logins'}>
      <BrowserHubAccess lang={language} currentUrl={null} siteOnly/>
    </AccountDetails>
    <MailAccountsPanel lang={language==='ko'?'ko':'en'}/>
    {/* 「Vooy 연결」 sits beside Grok Bot; its button closes 앱 설정 and opens 아젠투지 설정 → 연결 (the same App path). */}
    <AiLoginAccountsSettings revision={accountsApplied} onChanged={changed} showGrokBot beforeRows={projectPicker} onOpenVooy={onOpenExternalMcp} language={language}/>
    <AccountDetails title={copy.services}>
      <div data-testid="app-settings-services">
        <p className="mb-3 text-xs leading-5 text-[var(--ink-3)]">{copy.servicesHelp}</p>
        <MacCliAccountSwitcher revision={accountsApplied} language={language} compact advancedBelow onChanged={()=>{changed();setServicesChanged(n=>n+1);}}/>
        <PlatformCliSettings language={language} projects={projects} inAppSettings revision={servicesChanged}/>
      </div>
    </AccountDetails>
    <AccountDetails title={copy.sets}>
      <AccountSetsSettings language={language} revision={accountsChanged} onApplied={()=>{setAccountsApplied(n=>n+1);setServicesChanged(n=>n+1);}}/>
    </AccountDetails>
  </>;
}

export function AppearanceSettings({language,projects=[],accountProjects=[],onOpenProjectAccounts,onOpenData,onOpenSyncSetup,onOpenDeviceBackup,onSyncConnected,onOpenExternalMcp,onOpenComputerUse,reveal}:{
  language:Lang;reveal?:AppSettingsReveal|null;projects?:ProjectChoice[];accountProjects?:ProjectChoice[];onOpenProjectAccounts?:ProjectAccountNavigation;
  /** 「기기·동기화 → 고급 → 설치·연결 현황판」 (what the old 「데이터 동기화」 button opened). */
  onOpenData?:()=>void;
  /** The existing setup wizard at a page: the non-Mac 「동기화 시작」 and 「고급 → 직접 설정」 (`choose`), 「개인 웹 포털」 (`portal`). */
  onOpenSyncSetup?:(page:DeviceSyncSetupPage)=>void;
  /** 「쓰던 컴퓨터에서 옮겨오기」 (`restore`) and 「이 컴퓨터를 새 컴퓨터로 옮기기」 (`return`) open 기기 백업·이식 on that tab. */
  onOpenDeviceBackup?:(tab:DeviceSyncBackupTab)=>void;
  /** 「동기화 시작」 finished: the same app handler the helpdesk's cloud setup calls. Settings stay open on 「동기화 켜짐」. */
  onSyncConnected?:()=>void;
  onOpenExternalMcp?:()=>void;onOpenComputerUse?:()=>void;
}){
  const [theme,setTheme]=useState(readAppTheme);
  const [browser,setBrowser]=useState(readPreferredBrowser);
  const [open,setOpen]=useState(false);
  const [active,setActive]=useState<Section>('general');
  const [focused,setFocused]=useState<Section>('general');
  const [visited,setVisited]=useState<Section[]>(['general']);
  const [themeSaved,setThemeSaved]=useState(true);
  const [browserSaved,setBrowserSaved]=useState(true);
  const languageSaved=useSyncExternalStore(subscribeAppLanguage,isAppLanguagePersisted,()=>true);
  const dialog=useRef<HTMLDialogElement>(null);
  const projectNavigation=useRef<AbortController|null>(null);
  const scroll=useRef<HTMLDivElement>(null);
  const tablist=useRef<HTMLDivElement>(null);
  const local=!isDeployedWeb();
  const nativeMac=isTauri()&&/Macintosh/.test(navigator.userAgent);
  const sections=nativeMac?MAC_SECTIONS:SECTIONS;
  const copy=appSettingsCopy(language);

  useEffect(()=>{
    const update=(event:StorageEvent)=>{
      if(event.key===BROWSER_PREFERENCE_KEY||event.key===null)setBrowser(readPreferredBrowser());
      if(event.key!==APP_THEME_STORAGE_KEY&&event.key!==null)return;
      const next=normalizeAppTheme(event.newValue);setTheme(next);applyAppTheme(next);
    };
    window.addEventListener('storage',update);
    return ()=>window.removeEventListener('storage',update);
  },[]);
  useEffect(()=>{
    if(open)dialog.current?.showModal();else dialog.current?.close();
    return ()=>{projectNavigation.current?.abort();};
  },[open]);
  useEffect(()=>{
    if(scroll.current)scroll.current.scrollTop=0;
  },[active,open]);

  function show(){
    setActive('general');
    setFocused('general');
    setVisited(['general']);
    setOpen(true);
  }
  const revealed=useRef(0);
  useEffect(()=>{
    // Each request opens once. The deployed web has no tab but 일반, and a tab this computer lacks opens nothing else instead.
    if(!reveal||reveal.nonce===revealed.current||!local||!(sections as readonly Section[]).includes(reveal.section))return;
    revealed.current=reveal.nonce;
    setActive(reveal.section);setFocused(reveal.section);setVisited(['general',reveal.section]);setOpen(true);
  },[reveal,local,sections]);
  function closeSettings(){
    projectNavigation.current?.abort();
    dialog.current?.close();
    setOpen(false);
  }
  async function openProjectAccounts(id:string):Promise<ProjectAccountResult>{
    if(!onOpenProjectAccounts||projectNavigation.current)return 'unavailable';
    const controller=new AbortController();
    projectNavigation.current=controller;
    try{
      const result=await onOpenProjectAccounts(id,controller.signal);
      if(!result&&!controller.signal.aborted)closeSettings();
      return result;
    }catch{return 'unavailable';}
    finally{projectNavigation.current=null;}
  }
  function selectSection(section:Section){
    setActive(section);
    setFocused(section);
    setVisited(previous=>previous.includes(section)?previous:[...previous,section]);
  }
  function moveFocus(event:KeyboardEvent<HTMLButtonElement>,index:number){
    let next:number;
    switch(event.key){
      case 'ArrowRight':next=(index+1)%sections.length;break;
      case 'ArrowLeft':next=(index+sections.length-1)%sections.length;break;
      case 'Home':next=0;break;
      case 'End':next=sections.length-1;break;
      default:return;
    }
    event.preventDefault();
    tablist.current?.querySelectorAll('button')[next]?.focus();
  }

  return <>
    <button type="button" onClick={show} aria-haspopup="dialog" data-testid="appearance-settings">
      <Settings aria-hidden="true"/><span>{t(language,'appSettings')}</span>
    </button>
    {/* Keep the modal in the document's top-level host. Sidebar ownership left the project body inaccessible in Mac WebKit after close. */}
    {typeof document!=='undefined'&&createPortal(<dialog ref={dialog} onCancel={event=>{event.preventDefault();closeSettings();}} onClose={event=>{
      // A queued close event belongs to the previous opening if already reopened.
      if(!event.currentTarget.open)closeSettings();
    }} aria-labelledby="appearance-heading" className="workspace-appearance-dialog">
      <header className="workspace-settings-header">
        <h2 id="appearance-heading">{t(language,'appSettings')}</h2>
        <button type="button" autoFocus onClick={closeSettings} aria-label={t(language,'close')} className="workspace-settings-close"><X aria-hidden="true"/></button>
      </header>
      {local&&<div className="workspace-settings-tabs" ref={tablist} role="tablist" aria-labelledby="appearance-heading"
        onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget))setFocused(active);}}>
        {sections.map((section,index)=><button key={section} type="button" role="tab" id={tabId(section)} data-testid={tabId(section)}
          aria-selected={active===section} aria-controls={panelId(section)} tabIndex={focused===section?0:-1}
          onFocus={()=>setFocused(section)} onClick={event=>{event.currentTarget.focus();selectSection(section);}}
          onKeyDown={event=>moveFocus(event,index)}>{section==='authorization'?(language==='ko'?'기능 허용':'Feature permissions'):copy[section]}</button>)}
      </div>}
      <div className="workspace-settings-scroll" ref={scroll}>
        {sections.slice(0,local?sections.length:1).map(section=><div key={section} id={panelId(section)} data-testid={panelId(section)}
          role={local?'tabpanel':undefined} aria-labelledby={local?tabId(section):undefined} hidden={section!==active}>
          {section==='general'&&<>
            <AppLanguagePicker/>
            <fieldset className="workspace-theme-options">
              <legend className="mb-2.5">{t(language,'theme')}</legend>
              {(['gray','dark'] as const).map(value=><label key={value}>
                <input type="radio" name="app-theme" value={value} checked={theme===value} onChange={()=>{setTheme(value);setThemeSaved(saveAppTheme(value));}}/>
                <span aria-hidden="true" className="workspace-theme-preview" data-app-theme={value}><i/><i/><i/></span>
                <span className="text-[12.5px] font-bold text-[var(--ink)]">{t(language,value==='gray'?'lightTheme':'darkTheme')}
                  <span className="mt-0.5 block text-[11.5px] font-medium text-[var(--ink-3)]">{t(language,value==='gray'?'lightThemeDescription':'darkThemeDescription')}</span>
                </span>
              </label>)}
            </fieldset>
            {local&&<div className="mt-5 border-t border-[var(--line)] pt-5">
              <label htmlFor="preferred-browser" className="mb-2.5 block">{t(language,'defaultBrowser')}</label>
              <select id="preferred-browser" data-testid="preferred-browser" value={browser} aria-describedby="preferred-browser-help"
                onChange={event=>{const next=event.target.value as PreferredBrowser;setBrowser(next);setBrowserSaved(savePreferredBrowser(next));}} className={`w-full ${select}`}>
                {nativeMac&&<option value="agentstoz">아젠투지 브라우저</option>}
                <option value="ego-lite">Ego Lite · {t(language,'defaultMacOS')}</option>
                <option value="chrome">Google Chrome</option>
                <option value="system">{t(language,'systemBrowser')}</option>
              </select>
              <p id="preferred-browser-help" className="mt-2 text-xs leading-5 text-[var(--ink-3)]">{t(language,'browserPreferenceHelp')}</p>
              <WorkroomBrowserPlacementSetting buttonClass={select}/>
            </div>}
            <p role="status" className="mt-4 text-xs text-[var(--ink-3)]">{t(language,themeSaved&&browserSaved&&languageSaved?'savedPreference':'preferenceNotSaved')}</p>
          </>}
          {open&&visited.includes(section)&&section==='ai'&&<>
            <WorkroomDefaultAgentSetting buttonClass={select}/>
            <UserMcpSettings language={language}/>
          </>}
          {open&&visited.includes(section)&&section==='notifications'&&<DeviceNotifySettings surface="mac" local={deviceNotifyLocal}/>}
          {open&&visited.includes(section)&&section==='accounts'&&<><AccountsSettings language={language} projects={projects} accountProjects={accountProjects}
            onOpenProjectAccounts={onOpenProjectAccounts?openProjectAccounts:undefined} onOpenExternalMcp={onOpenExternalMcp?()=>{
              closeSettings();onOpenExternalMcp();
            }:undefined}/>
            {/* T8 (2026-12-07): every external AI service key lives here, under 계정. */}
            {nativeMac&&<>
              <TavilyCredentialSettings visible={active===section} ko={language==='ko'}/>
              <JevCredentialSettings visible={active===section} ko={language==='ko'}/>
            </>}
          </>}
          {open&&section==='authorization'&&active===section&&<AuthorizationStatusPanel ko={language==='ko'} onOpenComputerUse={onOpenComputerUse?()=>{
            closeSettings();onOpenComputerUse();
          }:undefined}/>}
          {/* 기기·동기화 (2026-12-18): the hub reads local state only when this tab is first opened — no Supabase call. */}
          {open&&visited.includes(section)&&section==='data'&&<DeviceSyncHub language={language} onConnected={onSyncConnected}
            onOpenBoard={onOpenData?()=>{closeSettings();onOpenData();}:undefined}
            onOpenSetup={onOpenSyncSetup?page=>{closeSettings();onOpenSyncSetup(page);}:undefined}
            onOpenDeviceBackup={onOpenDeviceBackup?tab=>{closeSettings();onOpenDeviceBackup(tab);}:undefined}/>}
        </div>)}
      </div>
    </dialog>,document.body)}
  </>;
}
