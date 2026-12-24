import React,{useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {LifeBuoy,Send,X} from 'lucide-react';
import {MacSetupPanel,type MacSetupTransport} from './MacSetupPanel';
import type {MacSetupToolId} from './macSetupCatalog';
import {ServiceAccountOnboarding} from './ServiceAccountOnboarding';
import {HelpdeskMobileSetup} from './HelpdeskMobileSetup';
import {HelpdeskScreenSetup} from './HelpdeskScreenSetup';
import {HelpdeskTailscaleSetup,type TailscaleStatusCheck} from './HelpdeskTailscaleSetup';
import {HelpdeskDevicesSetup,type HelpdeskDevicesTransport} from './HelpdeskDevicesSetup';
import {PlatformCliSettings} from './PlatformCliSettings';
import type {PlatformCliProvider} from './platformCliProtocol';
import OnboardingCodexLoginPanel from './OnboardingCodexLoginPanel';
import {terminalLocalRequest} from './aiTerminalClient';
import {matchHelpdeskDevGuide} from './helpdeskDevGuides';
import {HELPDESK_PATH,HELPDESK_GUIDES,helpdeskAnswerText,type HelpdeskAction,type HelpdeskProvider} from './helpdeskKnowledge';
import type {HelpdeskView} from './helpdeskHost';
import {MailAccountsPanel,useMailSetupBrowser} from './MailAccountsPanel';
import {HelpdeskBrowserAssist} from './HelpdeskBrowserAssist';
import {toolSetupTransport} from './HelpdeskToolSetupWindow';
import {AgentInstructionsConsentCard} from './AgentInstructionsConsentCard';
import {agentInstructionsPending,type AgentInstructionsMcpCandidate} from './agentInstructionsProtocol';
import {accountAgents,AiLoginAccountsSettings} from './AiLoginAccounts';
import {ASSIST_BUTTON,type AssistIntent} from './helpdeskAssistProtocol';
import type {AssistTransport} from './helpdeskAssistClient';
import {TavilyCredentialSettings} from './TavilyCredentialSettings';
import {isTauri} from './lib/env';
import './HelpdeskPanel.css';
const button='helpdesk-button';
export type HelpdeskTransport=(request:Record<string,unknown>)=>Promise<HelpdeskView>;
const native:HelpdeskTransport=body=>terminalLocalRequest(HELPDESK_PATH,body);
/** The AIs the AI 공통 지침 card can connect: installed ones, ticked when signed in. */
export function helpdeskMcpCandidates(connections:HelpdeskView['connections']|undefined):AgentInstructionsMcpCandidate[]{
  return (['codex','claude'] as const).flatMap((agent):AgentInstructionsMcpCandidate[]=>connections?.[agent]==='ready'?[{agent,signedIn:true}]
    :connections?.[agent]==='signed-out'?[{agent,signedIn:false}]:[]);
}
const HELPDESK_STEPS=[['install','프로그램'],['services','서비스 계정'],['auth','AI 연결'],['mobile','모바일 연결'],['devices','여러 기기'],['chat','도움받기']] as const;
export type HelpdeskStepId=(typeof HELPDESK_STEPS)[number][0];
/** The step tabs. The 「선택 필요」 marker is a description, not part of the name: the step stays 「AI 연결」 for screen readers and locators. */
export function HelpdeskSteps({activeTab,instructionsPending,onSelect}:{activeTab:string;instructionsPending:boolean;onSelect:(id:HelpdeskStepId)=>void}){
  const pendingNote=React.useId();
  return <nav aria-label="헬프데스크 준비 단계" className="helpdesk-steps">
    {HELPDESK_STEPS.map(([id,label])=>{const pending=id==='auth'&&instructionsPending;
      return <button type="button" key={id} aria-current={activeTab===id?'step':undefined} aria-describedby={pending?pendingNote:undefined} onClick={()=>onSelect(id)}>{label}{pending&&<span aria-hidden="true" data-testid="helpdesk-auth-pending"> · 선택 필요</span>}</button>;})}
    {instructionsPending&&<span id={pendingNote} className="helpdesk-sr-only">AI 공통 지침 선택 필요</span>}
  </nav>;
}
const labels={unknown:'연결 확인 필요',missing:'프로그램 설치 필요','signed-out':'계정 연결 필요',ready:'연결 확인됨',unsupported:'프로그램 업데이트 필요'};
type Guide=(typeof HELPDESK_GUIDES)[number];
type LocalTurn={question:string;answer:string;createdAt:number};
export function HelpdeskPanel({onClose,onAction,onStartLocalProject=()=>onAction('projects'),transport=native,standalone=false,firstRun=false,initialStage,setupTransport,codexLoginTransport,tailscaleStatusCheck,devicesTransport,onCloudConnected,assistIntent=null,assistTransport,localProjects=[],requestToolSetup=toolSetupTransport}:{onClose:()=>void;onAction:(action:HelpdeskAction)=>void;onStartLocalProject?:()=>void;transport?:HelpdeskTransport;standalone?:boolean;firstRun?:boolean;
  /** Opens on this stage (the header button while the AI 공통 지침 choice is pending). */initialStage?:'auth';onCloudConnected?:()=>void;setupTransport?:MacSetupTransport;codexLoginTransport?:(body:Record<string,unknown>)=>Promise<{status:number;body:any}>;tailscaleStatusCheck?:TailscaleStatusCheck;devicesTransport?:HelpdeskDevicesTransport;
  /** Opened from an account or setup screen in 헬프데스크 도움받기 mode. */assistIntent?:AssistIntent|null;assistTransport?:AssistTransport;localProjects?:{id:string;name:string}[];requestToolSetup?:typeof toolSetupTransport}){
  const [stage,setStage]=useState<'install'|'services'|'auth'|'mobile'|'screen'|'gws'|'chat'|'assist'|'tailscale'|'devices'|'mail'|'github'|'tavily'>(assistIntent?'assist':firstRun||initialStage==='auth'?'auth':'chat'),[provider,setProvider]=useState<HelpdeskProvider>('codex');
  const chosenProvider=useRef(false);
  const chooseProvider=(next:HelpdeskProvider)=>{chosenProvider.current=true;setProvider(next);};
  const [googleBack,setGoogleBack]=useState<'chat'|'mobile'|'services'>('chat');
  const [screenFromServices,setScreenFromServices]=useState(false);
  const [setupSelection,setSetupSelection]=useState<MacSetupToolId[]>();
  function selectSetupTools(next:MacSetupToolId[]){
    const previous=setupSelection??[provider];
    const codex=next.includes('codex');
    const claude=next.includes('claude');
    if(codex!==claude&&(codex!==previous.includes('codex')||claude!==previous.includes('claude'))){
      chooseProvider(codex?'codex':'claude');
    }
    setSetupSelection(next);
  }
  function openGoogleSetup(from:'chat'|'mobile'|'services'='chat') {
    setGoogleBack(from);
    setStage('gws');
  }
  // The help the person asked for here or on another screen. Browsing other stages keeps it; 도움받기 shows it again.
  type Back=Exclude<typeof stage,'assist'>;
  const [assist,setAssist]=useState<AssistIntent|null>(assistIntent),assistFrom=useRef<Back|'caller'>(assistIntent?'caller':'chat'),opened=useRef(false);
  // Asked from another screen when the helpdesk opened: 원래 화면으로 closes the helpdesk and that screen is there again.
  // Asked from a screen inside the open helpdesk: it returns to that stage.
  useEffect(()=>{if(assistIntent){if(opened.current&&stage!=='assist')assistFrom.current=stage;setAssist(assistIntent);setStage('assist');}opened.current=true;},[assistIntent]);
  const askAssist=(intent:AssistIntent,from:Back)=>{assistFrom.current=from;setAssist(intent);setStage('assist');};
  const [githubProjectId,setGithubProjectId]=useState('');
  // The 「AI 연결」 step keeps a marker until the AI 공통 지침 choice is saved (read by the card on that step).
  const [instructionsPending,setInstructionsPending]=useState(initialStage==='auth');
  const [mobileDataLoginOpen,setMobileDataLoginOpen]=useState(false);
  const [toolSetupBusy,setToolSetupBusy]=useState(false);
  async function startToolSetup(){
    if(toolSetupBusy)return;
    setToolSetupBusy(true);
    setError('');
    try {
      await requestToolSetup({operation:'start',requestId:crypto.randomUUID()});
    }catch(e){setError(e instanceof Error?e.message:'API 키 입력창을 열지 못했습니다.');}
    finally{setToolSetupBusy(false);}
  }
  const [gwsPreparation,setGwsPreparation]=useState(0),[moreAccounts,setMoreAccounts]=useState<boolean|'agy'>(false);
  const [serviceProvider,setServiceProvider]=useState<PlatformCliProvider>('github');
  const [view,setView]=useState<HelpdeskView|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[question,setQuestion]=useState('');
  const [supportRead,setSupportRead]=useState<'idle'|'failed'|'retrying'>('idle');
  const [guideSelection,setGuideSelection]=useState<{item:Guide;createdAt:number}|null>(null),[showGuides,setShowGuides]=useState(false),[localTurns,setLocalTurns]=useState<LocalTurn[]>([]);
  const dialog=useRef<HTMLDialogElement>(null),log=useRef<HTMLDivElement>(null),input=useRef<HTMLTextAreaElement>(null);
  const mailBrowser=useMailSetupBrowser(dialog);
  const lock=useRef(false),alive=useRef(true),request=useRef<Record<string,unknown>|null>(null),sequence=useRef(0),follow=useRef(false);
  async function read(body:Record<string,unknown>){
    const ticket=++sequence.current;
    const result=await transport(body);
    if(alive.current&&ticket===sequence.current){
      setView(result);
      setSupportRead('idle');
    }
    return result;
  }
  async function loadSupport(){
    const ticket=sequence.current+1;
    setSupportRead(state=>state==='failed'?'retrying':state);
    try {
      await read({operation:firstRun?'check':'status'});
    } catch {
      if(alive.current&&ticket===sequence.current)setSupportRead('failed');
    }
  }
  async function act(body:Record<string,unknown>){
    if(lock.current)return;lock.current=true;setBusy(true);setError('');
    try{const result=await read(body),pending=request.current;if(pending&&result.jobs.some(j=>j.id===pending.requestId))setQuestion(current=>current.trim()===pending.question?'':current);request.current=null;return result;}
    catch(e){setError(e instanceof Error?e.message:'결과를 확인하지 못했습니다. 같은 요청 결과를 확인하세요. 자동으로 다시 보내지 않습니다.' );}
    finally{lock.current=false;if(alive.current)setBusy(false);}
  }
  useEffect(()=>{
    alive.current=true;
    if(!standalone&&!dialog.current?.open)dialog.current?.showModal();
    void loadSupport();
    return()=>{alive.current=false;sequence.current++;};
  },[transport,firstRun]);
  const running=view?.jobs.find(j=>j.state==='running'),ready=view?.connections[provider]==='ready';
  const authCheckStarted=useRef(firstRun);
  useEffect(()=>{
    if(stage!=='auth'){
      authCheckStarted.current=false;
      return;
    }
    if(authCheckStarted.current||!view||running||busy)return;
    authCheckStarted.current=true;
    void act({operation:'check'});
  },[stage,view,running,busy]);
  useEffect(()=>{
    if(chosenProvider.current||!view||view.connections[provider]==='ready')return;
    const other=provider==='codex'?'claude':'codex';
    const current=view.connections[provider];
    if(view.connections[other]==='ready'||
      (stage==='auth'&&(current==='missing'||current==='unsupported')&&view.connections[other]==='signed-out')){
      setProvider(other);
    }
  },[provider,view,stage]);
  useEffect(()=>{if(!running)return;const timer=setInterval(()=>{if(!document.hidden)void read({operation:'status'}).catch(()=>{});},2000);return()=>clearInterval(timer);},[running?.id,transport]);
  useEffect(()=>{if(stage==='chat')input.current?.focus();},[stage]);
  useEffect(()=>{if(follow.current&&log.current)log.current.scrollTop=log.current.scrollHeight;},[view?.revision,localTurns.length,guideSelection,showGuides,stage]);
  function chooseGuide(g:Guide){follow.current=true;setGuideSelection({item:g,createdAt:Date.now()});}
  async function send(){
    if(!question.trim()||running||lock.current)return;
    follow.current=true;
    const devGuide=matchHelpdeskDevGuide(question);
    if(devGuide){setQuestion('');chooseGuide(devGuide);return;}
    if(/메일함|이메일|메일 계정|mailbox/i.test(question)&&/등록|연결|설정|add|register|connect/i.test(question)){
      setQuestion('');setStage('mail');return;
    }
    if(/\bgithub\b|깃허브/i.test(question)&&/가입|연결|설정|계정|로그인|connect|sign.?up/i.test(question)){
      setQuestion('');setStage('github');return;
    }
    if(/\bgemini\b|제미나이/i.test(question)&&/api\s*키|api\s*key/i.test(question)&&/입력|등록|저장|설정|연결|set up|enter|save/i.test(question)){
      setQuestion('');await startToolSetup();return;
    }
    if(!ready){
      setLocalTurns(turns=>[...turns.slice(-7),{question:question.trim(),createdAt:Date.now(),answer:'AI 답변을 받으려면 Codex 또는 Claude를 연결해 주세요. 지금은 앱에 포함된 기본 안내로 도와드릴게요.'}]);
      setQuestion('');setShowGuides(true);return;
    }
    if(!view)return;
    // A lost acknowledgement is resolved by status, never by allocating a new request ID.
    if(request.current){await act({operation:'status'});return;}
    const body={operation:'ask',provider,question:question.trim(),requestId:crypto.randomUUID(),expectedRevision:view.revision};request.current=body;
    await act(body);
  }
  function guideAction(g:Guide){
    if(g.id==='dev-antigravity-login'){
      if(accountAgents().includes('agy')){setMoreAccounts('agy');setStage('auth');}
      return;
    }
    if(g.action==='mail'||g.action==='github'||g.action==='tavily')setStage(g.action);else if(g.id==='start'||g.id==='dev-mac-ai-preparation')setStage('install');else if(g.id==='phone'||g.id==='dev-mobile-first-setup'||g.id==='dev-mobile-wipe-result')setStage('mobile');else if(g.id==='screen'){setScreenFromServices(false);setStage('screen');}else if(g.id==='gws'||g.id==='dev-google-workspace-account')openGoogleSetup();else if(g.id==='devices')setStage('devices');else onAction(g.action);
  }
  const timeline:{id:string;at:number;node:React.ReactNode}[]=[];
  const guide=guideSelection?.item;
  if(guide&&guideSelection)timeline.push({id:'guide',at:guideSelection.createdAt,node:<article className="helpdesk-message helpdesk-message--assistant" aria-label="기본 안내"><span className="helpdesk-speaker">헬프데스크 · 기본 안내</span><div className="helpdesk-bubble"><h3>{guide.title}</h3><p>{guide.text}</p>{guide.id==='error'?<div className="helpdesk-intents"><button type="button" onClick={()=>setStage('install')}>설치가 멈췄어요</button><button type="button" onClick={()=>setStage('auth')}>로그인이 안 돼요</button><button type="button" onClick={()=>onAction('report')}>오류 신고·개선 요청</button></div>:<button type="button" className={button+' helpdesk-primary'} disabled={guide.id==='dev-antigravity-login'&&!accountAgents().includes('agy')} onClick={()=>guideAction(guide)}>{guide.id==='start'?'프로그램 준비 시작':guide.label}</button>}</div></article>});
  localTurns.forEach((turn,i)=>timeline.push({id:'local-'+i,at:turn.createdAt,node:<React.Fragment><article className="helpdesk-message helpdesk-message--user"><span className="helpdesk-speaker">나</span><p className="helpdesk-bubble">{turn.question}</p></article><article className="helpdesk-message helpdesk-message--assistant"><span className="helpdesk-speaker">헬프데스크 · 기본 안내</span><div className="helpdesk-bubble"><p>{turn.answer}</p><button type="button" className={button} onClick={()=>setStage('auth')}>AI 연결하기</button></div></article></React.Fragment>}));
  view?.jobs.forEach(j=>timeline.push({id:j.id,at:j.createdAt,node:<React.Fragment>{j.question&&<article className="helpdesk-message helpdesk-message--user"><span className="helpdesk-speaker">나</span><p className="helpdesk-bubble">{j.question}</p></article>}<article className="helpdesk-message helpdesk-message--assistant" data-request-id={j.id}><span className="helpdesk-speaker">헬프데스크 · {j.provider==='codex'?'Codex':'Claude'}{j.kind==='login'?' · 공식 인증':''}</span><div className="helpdesk-bubble">{j.state==='running'?<p role="status">{j.kind==='login'?'공식 로그인 화면에서 마무리해 주세요.':'답변을 준비하고 있어요…'}</p>:<p>{j.answer?helpdeskAnswerText(j.answer):j.message}</p>}</div></article></React.Fragment>}));
  timeline.sort((a,b)=>a.at-b.at);
  const parentTab: Partial<Record<typeof stage, typeof stage>> = {
    gws: googleBack==='mobile'?'mobile':'services',
    screen: screenFromServices?'services':'mobile',
    assist: 'chat',
    tailscale: 'devices',
    github: 'services',
  };
  const activeTab = parentTab[stage]??stage;
  const body=<>
    <header className="helpdesk-header"><span className="helpdesk-avatar" aria-hidden="true"><LifeBuoy size={24}/></span><div><h2 id="agentstoz-helpdesk-title">아젠투지 헬프데스크</h2><p>설치와 사용을 한 단계씩 도와드려요</p></div><button type="button" className="helpdesk-close" onClick={onClose} aria-label="헬프데스크 닫기"><X size={18}/></button></header>
    <HelpdeskSteps activeTab={activeTab} instructionsPending={instructionsPending} onSelect={setStage}/>
    {stage==='install'&&<div className="helpdesk-task">
      <div className="helpdesk-bubble">
        <strong>먼저 어떤 일을 시작할까요?</strong>
        <p>프로젝트 폴더 등록은 지금 할 수 있어요. AI 작업, 동기화, 배포에 필요한 프로그램은 아래에서 고르세요. Mac 암호는 macOS가 띄운 창에만 입력하세요.</p>
        <button type="button" className={button} onClick={onStartLocalProject}>로컬 프로젝트부터 시작</button>
      </div>
      <MacSetupPanel compact transport={setupTransport} initialSelected={setupSelection??[provider]}
        onSelectionChange={selectSetupTools} primaryLabel="선택한 프로그램 준비"/>
      <div className="helpdesk-actions">
        <button type="button" className={button+' helpdesk-primary'} onClick={()=>setStage('auth')}>AI 연결로 이동</button>
        <button type="button" className={button} onClick={()=>setStage('services')}>서비스 계정 연결하기</button>
      </div>
    </div>}
    {stage==='services'&&<>
      <div className="helpdesk-assist-entry" role="group" aria-label={ASSIST_BUTTON}>
        <span>{ASSIST_BUTTON} · 공식 화면 이동과 이름·이메일 입력을 함께 진행해요</span>
        <button type="button" className={button} onClick={()=>setStage('github')}>GitHub</button>
        {(['supabase','vercel'] as const).map(service=><button key={service} type="button" className={button}
          onClick={()=>askAssist({service,goal:'connect',stage:'services',scope:{kind:'first-setup'},origin:'helpdesk-services'},'services')}>
          {service==='supabase'?'Supabase':'Vercel'}
        </button>)}
        <button type="button" className={button} onClick={()=>openGoogleSetup('services')}>Google Workspace</button>
        <button type="button" className={button} onClick={()=>onAction('web-portal')}>Vercel 웹앱 Google 로그인 · 선택</button>
        <button type="button" className={button} onClick={()=>{setScreenFromServices(true);setStage('screen');}}>Cloudflare 외부망 연결</button>
      </div>
      <ServiceAccountOnboarding provider={serviceProvider} onProviderChange={setServiceProvider}
        onCloudConnected={onCloudConnected} onGoogleSetup={()=>openGoogleSetup('services')}
        onInstall={service=>{
          setSetupSelection(current=>[...new Set([...(current??[provider]),service])]);
          setStage('install');
        }}
        onOpenSync={()=>onAction('setup')} onContinue={()=>setStage('auth')}/>
    </>}
    {stage==='mobile'&&<HelpdeskMobileSetup onAction={onAction} dataLoginOpen={mobileDataLoginOpen} onDataLoginOpen={setMobileDataLoginOpen} onAccounts={p=>{if(p==='google-workspace')openGoogleSetup('mobile');else{setServiceProvider(p);setStage('services');}}}/>}
    {stage==='screen'&&<HelpdeskScreenSetup initialGuide={screenFromServices?'internet':undefined} onCloudflareAssist={screenFromServices?()=>askAssist({service:'cloudflare',goal:'connect',stage:'screen',scope:{kind:'first-setup'},origin:'helpdesk-services'},'screen'):undefined} backLabel={screenFromServices?'서비스 계정으로 돌아가기':undefined} onBack={()=>setStage(screenFromServices?'services':'chat')}/>}
    {stage==='tailscale'&&<HelpdeskTailscaleSetup onBack={()=>setStage('devices')} backLabel="기기 연결로 돌아가기" checkStatus={tailscaleStatusCheck}/>}
    {stage==='devices'&&<HelpdeskDevicesSetup onAction={onAction} onOpenTailscale={()=>setStage('tailscale')} onBack={()=>setStage('chat')} transport={devicesTransport}/>}
    {stage==='gws'&&<section className="helpdesk-task" aria-label="Google Workspace 연결 준비"><div className="helpdesk-bubble"><h3>Google Workspace 연결</h3><p>Google 계정을 확인하고, 필요한 프로그램과 클라이언트를 준비한 다음 공식 화면에서 로그인하세요. 이미 준비한 항목은 다시 설정할 필요가 없어요.</p><div className="helpdesk-actions"><button type="button" className={button+' helpdesk-primary'} onClick={()=>askAssist({service:'google-workspace',goal:'connect',stage:'gws',scope:{kind:'first-setup'},origin:'helpdesk-gws'},'gws')}>{ASSIST_BUTTON} · Google Console 함께 진행</button><button type="button" className={button} onClick={()=>setStage(googleBack)}>{googleBack==='mobile'?'모바일 준비로 돌아가기':googleBack==='services'?'서비스 계정으로 돌아가기':'질문으로 돌아가기'}</button></div></div><MacSetupPanel transport={setupTransport} focusedTool="google-workspace" primaryLabel="Google 프로그램 준비 · 이어하기" onPrepared={()=>setGwsPreparation(v=>v+1)}/><PlatformCliSettings preparationRevision={gwsPreparation} expanded newcomer initialProvider="google-workspace" language="ko" projects={localProjects} purpose="project-cli" onOpenSync={()=>onAction('setup')}/>{!localProjects.length&&<button type="button" className={button} onClick={onStartLocalProject}>작업할 프로젝트 폴더 등록</button>}</section>}
    {stage==='auth'&&<section aria-label="사용할 AI 인증" className="helpdesk-task"><div className="helpdesk-bubble"><strong>사용할 AI 하나만 연결하면 돼요.</strong><p>Codex나 Claude를 연결하면 헬프데스크가 질문에 답하고 서비스 연결 화면을 함께 확인할 수 있어요. 비밀번호와 인증 코드는 공식 로그인 화면에 입력하세요.</p></div><div className="helpdesk-provider-choices">{(['codex','claude'] as const).map(p=><button key={p} type="button" className={button} aria-pressed={provider===p} onClick={()=>chooseProvider(p)}>{p==='codex'?'Codex':'Claude'} · {labels[view?.connections[p]??'unknown']}</button>)}</div>
      {view?.connections[provider]==='missing'?<MacSetupPanel key={provider} focusedTool={provider} transport={setupTransport} primaryLabel={provider==='codex'?'Codex 설치하기':'Claude Code 설치하기'} onPrepared={()=>void act({operation:'check'})}/>
       :provider==='codex'?<OnboardingCodexLoginPanel autoCheck={firstRun} continueLabel="헬프데스크에서 질문하기" transport={codexLoginTransport} onContinue={()=>void act({operation:'check'}).then(v=>{if(v?.connections.codex==='ready')setStage('chat');})}/>:<div className="helpdesk-bubble"><p>Claude Code의 공식 로그인 화면을 열어요. 이미 연결했다면 아래에서 연결을 다시 확인해 주세요.</p><button type="button" className={button} disabled={busy||!!running||view?.connections.claude!=='signed-out'} onClick={()=>{if(!view)return;const b={operation:'login',provider:'claude',requestId:crypto.randomUUID(),expectedRevision:view.revision};request.current=b;void act(b);}}>Claude 공식 로그인 시작</button></div>}
      {/* 2026-12-11: right under sign-in, not below the actions — the first-run screen's only route to the MCP and skills.
          Every installed AI is listed; the signed-in ones start ticked and connect in one 적용. */}
      <AgentInstructionsConsentCard mcpCandidates={helpdeskMcpCandidates(view?.connections)} onView={next=>setInstructionsPending(agentInstructionsPending(next))}/>
      <div className="helpdesk-actions"><button type="button" className={button} onClick={()=>askAssist({service:provider,goal:'auth',stage:'auth',scope:{kind:'first-setup'},origin:'helpdesk-auth'},'auth')}>{ASSIST_BUTTON} · {provider==='codex'?'Codex':'Claude'} 연결 단계 보기</button><button type="button" className={button} disabled={busy||!!running} onClick={()=>void act({operation:'check'})}>인증·연결 다시 확인</button><button type="button" className={button+(ready?' helpdesk-primary':'')} onClick={()=>setStage('chat')}>{firstRun?(ready?'헬프데스크 시작':'AI는 나중에 연결'):'질문으로 돌아가기'}</button></div>
      {provider==='claude'&&view?.jobs.at(-1)?.kind==='login'&&<p role="status">{running?'공식 로그인 화면에서 마무리해 주세요.':view.jobs.at(-1)?.answer||view.jobs.at(-1)?.message}</p>}
      {/* 2026-11-13: more than one account of the same AI (회사·개인) — the same accounts as 앱 설정 → 계정 → AI 로그인 계정. Read only when opened. */}
      <details className="helpdesk-bubble" data-testid="helpdesk-ai-accounts" open={!!moreAccounts} onToggle={e=>{
        const open=e.currentTarget.open;
        setMoreAccounts(current=>open?(current==='agy'?'agy':true):false);
      }}>
        <summary className="cursor-pointer font-semibold">계정을 여러 개 쓰려면 (회사·개인 등)</summary>
        {moreAccounts&&<div className="mt-2"><p>Antigravity 계정도 아래에서 추가할 수 있습니다. 계정을 선택하고 「공식 로그인」을 누르면 열린 Antigravity 화면에서 Google 인증을 진행합니다.</p><AiLoginAccountsSettings initialOpenAgent={moreAccounts==='agy'?'agy':undefined}/></div>}
      </details>
    </section>}
    {stage==='mail'&&<section className="helpdesk-task"><MailAccountsPanel guided onOpenSetup={mailBrowser.open}/><button type="button" className={button} onClick={()=>setStage('chat')}>도움으로 돌아가기</button></section>}
    {stage==='tavily'&&<section className="helpdesk-task" aria-label="Tavily 키 등록">
      {isTauri()&&/Macintosh/.test(navigator.userAgent)
        ? <TavilyCredentialSettings ko/>
        : <p className="helpdesk-bubble">Mac의 AgentsToZ 앱에서 「앱 설정 → 계정 → Tavily 웹 검색」을 여세요.</p>}
      <button type="button" className={button} onClick={()=>setStage('chat')}>질문으로 돌아가기</button>
    </section>}
    {stage==='github'&&<section className="helpdesk-task" aria-label="GitHub 프로젝트 연결">
      <div className="helpdesk-bubble"><h3>GitHub 가입·프로젝트 연결</h3><p>기존에 저장한 계정이 있으면 재사용할 수 있습니다.</p>
      <label className="assist-field">연결할 프로젝트<select value={githubProjectId} onChange={event=>setGithubProjectId(event.target.value)}>
        <option value="">프로젝트 선택</option>{localProjects.map(project=><option key={project.id} value={project.id}>{project.name}</option>)}
      </select></label>
      <div className="helpdesk-actions">
        <button type="button" className={button+' helpdesk-primary'} disabled={!localProjects.some(project=>project.id===githubProjectId)} onClick={()=>askAssist({service:'github',goal:'signup',stage:'services',scope:{kind:'project',projectId:githubProjectId},origin:'helpdesk-services'},'github')}>아젠투지 브라우저에서 시작</button>
        <button type="button" className={button} onClick={()=>askAssist({service:'github',goal:'signup',stage:'services',scope:{kind:'account-add'},origin:'helpdesk-services'},'github')}>계정만 먼저 연결</button>
        <button type="button" className={button} onClick={()=>setStage('chat')}>돌아가기</button>
      </div></div>
    </section>}
    {stage==='assist'&&<HelpdeskBrowserAssist intent={assist} preferredAi={provider} transport={assistTransport} onBack={()=>{const back=assistFrom.current;if(back==='caller')onClose();else setStage(back);}} onOpenStage={s=>setStage(s)}/>}
    {stage==='chat'&&<>
      <div ref={log} role="log" aria-label="헬프데스크 대화" aria-live="polite" className="helpdesk-log" onScroll={()=>{const n=log.current;if(n)follow.current=n.scrollHeight-n.scrollTop-n.clientHeight<80;}}>
        <article className="helpdesk-message helpdesk-message--assistant"><span className="helpdesk-speaker">헬프데스크 · 기본 안내</span><div className="helpdesk-bubble"><p className="helpdesk-greeting">안녕하세요! 아젠투지를 처음 쓰시나요?</p><p>어려운 용어를 몰라도 괜찮아요. 아래에서 고르거나, 궁금한 점을 편하게 적어 주세요.</p><div className="helpdesk-intents"><button type="button" onClick={()=>setStage('install')}>처음 설치해요</button><button type="button" onClick={()=>setStage('github')}>GitHub 가입·프로젝트 연결</button><button type="button" onClick={()=>openGoogleSetup()}>Google Workspace 가입·연결</button><button type="button" disabled={toolSetupBusy} onClick={()=>void startToolSetup()}>Gemini Live API 키 입력</button><button type="button" onClick={()=>setStage('mail')}>메일함 여러 개 등록 도움받기</button><button type="button" onClick={()=>{setShowGuides(true);chooseGuide(HELPDESK_GUIDES[1]);}}>사용법이 궁금해요</button><button type="button" onClick={()=>setStage('mobile')}>iPhone 로그인·연결 도와주세요</button><button type="button" onClick={()=>{setScreenFromServices(false);setStage('screen');}}>iPad·iPhone Mac 화면 연결</button><button type="button" onClick={()=>setStage('devices')}>여러 Mac·Windows 연결</button><button type="button" onClick={()=>{setShowGuides(true);chooseGuide(HELPDESK_GUIDES[6]);}}>문제가 생겼어요</button>{assist&&<button type="button" onClick={()=>setStage('assist')}>{ASSIST_BUTTON} 화면으로</button>}</div></div></article>
        {showGuides&&<div className="helpdesk-suggestions" aria-label="자주 묻는 질문">{HELPDESK_GUIDES.map(g=><button type="button" key={g.id} onClick={()=>chooseGuide(g)}>{g.question}</button>)}</div>}
        {timeline.map(item=><React.Fragment key={item.id}>{item.node}</React.Fragment>)}
      </div>
      <form className="helpdesk-composer" onSubmit={e=>{e.preventDefault();void send();}}>
        <div className="helpdesk-input"><label htmlFor="helpdesk-question" className="sr-only">헬프데스크 질문</label><textarea ref={input} id="helpdesk-question" aria-label="헬프데스크 질문" maxLength={2000} value={question} onChange={e=>setQuestion(e.target.value)} placeholder="무엇부터 해야 할지 모르겠어요" onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.nativeEvent.keyCode!==229){e.preventDefault();void send();}}}/><button type="submit" aria-label="보내기" disabled={busy||!!running||!!request.current||!question.trim()}><Send size={18}/><span>보내기</span></button></div>
        <div className="helpdesk-composer-tools"><label>답변 AI <select aria-label="도움을 받을 AI" value={provider} disabled={busy||!!running} onChange={e=>chooseProvider(e.target.value as HelpdeskProvider)}><option value="codex">Codex</option><option value="claude">Claude</option></select></label><span>{ready?'연결 확인됨':'지금은 기본 안내로 도와드려요'}</span><button type="button" disabled={busy||!!running} onClick={()=>void act({operation:'check'})}>AI 연결 확인</button>{!ready&&<button type="button" onClick={()=>setStage('auth')}>AI 연결하기</button>}</div>
      </form>
      <details className="helpdesk-privacy"><summary>대화 보관과 개인정보 안내</summary><p>AI 질문은 선택한 본인 계정으로 실행됩니다. 질문·최근 지원 대화·프로그램 준비 상태만 전달하며 프로젝트 기억과 인증 비밀은 포함하지 않습니다. 최근 지원 요청 12개를 이 기기에 보관합니다. 기본 안내 대화는 이 창에서만 보이며, 실제 업무와 기억 저장은 프로젝트 워크룸에서 확인하세요.</p></details>
    </>}
    {supportRead!=='idle'&&!error&&<>
      {supportRead==='failed'&&<p role="alert" className="helpdesk-error">지원 상태를 읽지 못했습니다. 기본 안내는 계속 볼 수 있습니다.</p>}
      <div className="helpdesk-recovery"><button type="button" className={button} disabled={supportRead==='retrying'||busy} onClick={()=>void loadSupport()}>지원 상태 다시 확인</button></div>
    </>}
    {error&&<p role="alert" className="helpdesk-error">{error}</p>}
    {(error||running)&&<div className="helpdesk-recovery"><button type="button" className={button} disabled={busy} onClick={()=>void act({operation:'status'})}>같은 요청 결과 확인</button>{running&&<button type="button" className={button} disabled={busy} onClick={()=>void act({operation:'cancel',id:running.id})}>진행 중인 지원 요청 중지</button>}</div>}
  </>;
  if(standalone)return <section className="helpdesk-shell helpdesk-shell--standalone">{body}</section>;
  return <>{mailBrowser.resumeButton}{createPortal(<dialog ref={dialog} aria-labelledby="agentstoz-helpdesk-title" onCancel={e=>{e.preventDefault();onClose();}} className="helpdesk-shell">{body}</dialog>,document.body)}</>;
}
