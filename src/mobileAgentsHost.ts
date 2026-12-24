import {isAbsolute,relative} from 'node:path';
import {visibleContextSessions} from './contextSessionVisibility';
import {aiTerminalCoreAgent} from './aiTerminalProtocol';
import type {ContextSession} from './contextSessionMemoryPath';
import {managedSessionNumber,type ManagedSessionCandidate} from './managedSessionDirectory';
import type {LiveDesktopSendOptions,LiveDesktopTurn} from './liveDesktopComposer';
import type {ContextOrcaOutcome,OrcaLiveQuestion} from './contextOrcaCommand';
import {HERMES_DESKTOP_BUNDLE,type HermesLiveSession} from './liveHermesDesktop';
import {PASEO_DESKTOP_BUNDLE,type PaseoLiveSession} from './livePaseoDesktop';
import type {PaseoLiveReply} from './livePaseoRemote';
import type {LivePaseoQuestionInput,LivePaseoQuestionResult} from './livePaseoQuestion';
import {
  MOBILE_AGENT_BRANCH_MAX,MOBILE_AGENT_LIMIT,MOBILE_AGENT_PROJECT_MAX,MOBILE_AGENT_REF_TTL_MS,MOBILE_AGENT_TITLE_MAX,
  mobileAgentScreenLines,mobileAgentText,normalizeMobileAgentOpen,normalizeMobileAgentScreen,normalizeMobileAgents,
  type MobileAgentName,type MobileAgentOpen,type MobileAgentOpenCode,type MobileAgentOpenResult,type MobileAgentRow,
  type MobileAgentScreenCode,type MobileAgentScreenResult,
  type MobileAgentState,type MobileAgentSurface,type MobileAgents,
} from './mobileAgents';

/** Share concurrent host reads of the same registration generation. Each consumer applies its own project grant. */
export function createMobileAgentInventoryReader<Result>(authority:()=>string,read:(generation:string)=>Promise<Result>){
  let pending:{generation:string;result:Promise<Result>}|null=null;
  return (generation=authority())=>{
    if(pending?.generation===generation)return pending.result;
    const result=read(generation).then(value=>{
      if(authority()!==generation)throw Error('등록된 프로젝트 목록이 변경되었습니다. 다시 시도하세요.');
      return value;
    });
    pending={generation,result};
    const clear=()=>{if(pending?.result===result)pending=null;};
    void result.then(clear,clear);
    return result;
  };
}

/** The phone's projects on this Mac: runtime target id → its control id and name. Only these appear or open. */
export type MobileAgentGrant = ReadonlyMap<string,{controlId:string;name:string}>;
type MobileContextSession=ContextSession|HermesLiveSession|PaseoLiveSession;
export interface MobileAgentInventory {
  /** Includes registrations outside the grant so a nested registration can claim its own sessions. */
  targets:readonly {targetId:string;cwd:string}[];
  /** A partial scan can prove an exact checkout root but cannot rule out omitted nested registrations. */
  complete?:boolean;
  sessions:readonly MobileContextSession[];
  claudeDesktopSettings?:ReadonlyMap<string,{model:string;effort:string}>;
  canonical(path:string):string|null;
}
export interface MobileAgentWorkroom {id:string;targetId:string;agent:string;createdAt:string}
export interface MobileAgentWorkroomActivity {sessionId:string;state:string;since:number}
export interface ContextFocus {success:boolean;exact?:boolean}

/** A session of another app counts as working while its last activity is this recent. */
export const MOBILE_AGENT_WORKING_MS = 3*60_000;
/** Older observations are left out (Done stays to a day, like the Mac's own session list). */
export const MOBILE_AGENT_HORIZON_MS = 24*60*60_000;
const EXACT_KINDS = new Set(['cmux-surface','orca-worktree-terminal','chatgpt-thread','claude-desktop-thread']);
/** The app that hosts each surface: brought forward when the Mac cannot name the session's own window. */
export function mobileAgentBundle(surface:MobileAgentSurface,agent:MobileAgentName):string|null {
  switch(surface){
    case 'orca':return 'com.stablyai.orca';
    case 'cmux':return 'com.cmuxterm.app';
    case 'iterm':return 'com.googlecode.iterm2';
    case 'terminal':return 'com.apple.Terminal';
    case 'vscode':return 'com.microsoft.VSCode';
    case 'desktop-app':return agent==='claude'?'com.anthropic.claudefordesktop':agent==='codex'?'com.openai.codex':agent==='hermes'?HERMES_DESKTOP_BUNDLE:null;
    default:return null;
  }
}
export function mobileAgentSurface(kind:string):MobileAgentSurface {
  if(kind==='orca-floating'||kind==='orca-worktree')return 'orca';
  if(kind==='claude-bg-agent')return 'background';
  return (['cmux','iterm','terminal','vscode','desktop-app'] as const).find(s=>s===kind)??'unknown';
}
export function mobileAgentName(agent:string):MobileAgentName {
  const base=agent.toLowerCase().split(/[:\s/-]/)[0]??'';
  if(base==='antigravity')return 'agy';
  return (['claude','codex','hermes','agy','gemini'] as const).find(name=>name===base)??'other';
}
/** What a press does for a session of another app. */
export function mobileAgentOpenPlan(session:MobileContextSession,surface:MobileAgentSurface,agent:MobileAgentName):Exclude<MobileAgentOpen,'workroom'> {
  if(session.sourceAgent==='paseo')return 'app';
  const nav=session.navigation;
  if(nav?.available&&nav.exact&&nav.kind&&EXACT_KINDS.has(nav.kind))return 'window';
  if(session.sourceAgent==='codex'&&surface==='desktop-app')return 'screen';
  if(nav?.available&&nav.kind==='orca-floating-workspace')return 'app';
  if(surface==='background'||nav?.kind==='claude-agent-view')return 'screen';
  return mobileAgentBundle(surface,agent)?'app':'screen';
}

function within(root:string,path:string){const r=relative(root,path);return r===''||(!isAbsolute(r)&&r!=='..'&&!r.startsWith('../')&&!r.startsWith('..\\'));}

export interface Owned {session:MobileContextSession;targetId:string;surface:MobileAgentSurface;agent:MobileAgentName}
/** Sessions of other apps owned by one of the phone's projects. The owner is the most specific registered project that
 *  contains the session's canonical cwd: never a parent of a nested registration, never a guess between duplicates. */
export function ownedSessions(input:MobileAgentInventory,grant:MobileAgentGrant):Owned[] {
  const paths=new Map<string,string|null>();
  const canonical=(path:string)=>{
    if(!paths.has(path))paths.set(path,input.canonical(path));
    return paths.get(path)??null;
  };
  const targets=input.targets.flatMap(t=>{const cwd=canonical(t.cwd);return cwd&&isAbsolute(cwd)?[{targetId:t.targetId,cwd}]:[];});
  const owners=new Map<string,string|null>();
  const rows:Owned[]=[];
  for(const session of visibleContextSessions(input.sessions)){
    if(session.workroomSessionId||!['claude','codex','hermes','paseo'].includes(session.sourceAgent)||typeof session.cwd!=='string')continue;
    if(!Number.isFinite(session.ageMs)||session.ageMs<0||session.ageMs>=MOBILE_AGENT_HORIZON_MS)continue;
    const linked=session.sourceAgent==='paseo'?session.paseo.linked:undefined;
    const agent=mobileAgentName(session.sourceAgent==='paseo'?session.paseo.provider:session.sourceAgent);
    if(linked){
      if(grant.has(linked.targetId)&&targets.filter(t=>t.targetId===linked.targetId).length===1)
        rows.push({session,targetId:linked.targetId,surface:'desktop-app',agent});
      continue;
    }
    if(!isAbsolute(session.cwd))continue;
    const cwd=canonical(session.cwd);if(!cwd)continue;
    if(!owners.has(cwd)){
      let owner:string|null=null,longest=-1;
      for(const target of targets){
        const ownsPath=input.complete===false?relative(target.cwd,cwd)==='':within(target.cwd,cwd);
        if(target.cwd.length<longest||!ownsPath)continue;
        owner=target.cwd.length===longest?null:target.targetId;
        longest=target.cwd.length;
      }
      owners.set(cwd,owner);
    }
    const targetId=owners.get(cwd);
    if(!targetId||!grant.has(targetId))continue;
    rows.push({session,targetId,surface:mobileAgentSurface(session.surfaceKind),agent});
  }
  return rows;
}

function workroomState(state:string|undefined):MobileAgentState|null {
  if(state==='exited')return null;
  if(state==='needs-answer')return 'needs-answer';
  if(state==='working'||state==='starting')return 'working';
  return 'idle';
}
const rank:Record<MobileAgentState,number>={'needs-answer':0,working:1,idle:2};

interface Ref {owner:string;sessionId:string;agent:MobileContextSession['sourceAgent'];targetId:string;surface:MobileAgentSurface;expiresAt:number;canFollowUp:boolean;paseoRoute?:string}
export function paseoRoute(session:MobileContextSession){
  if(session.sourceAgent!=='paseo')return undefined;
  const {serverId,agentId,provider,recordPath,linked}=session.paseo;
  const location=linked?[linked.registrationId,linked.workspaceId,linked.targetId]:[recordPath];
  return JSON.stringify([serverId,agentId,provider,session.cwd,location]);
}
export function managedExternalSession({session,targetId,surface,agent}:Owned, includeObserved = false):ManagedSessionCandidate|null {
  const title=mobileAgentText(session.threadTitle,MOBILE_AGENT_TITLE_MAX);
  if(session.sourceAgent==='paseo'){
    const identity=paseoRoute(session);
    if(identity)return {targetId,identity,title,agent,route:{surface:'paseo',serverId:session.paseo.serverId,agentId:session.paseo.agentId}};
  }
  if(session.sourceAgent==='codex'&&surface==='desktop-app'&&session.navigation?.kind==='chatgpt-thread'
    &&session.navigation.exact&&session.navigation.available){
    return {targetId,identity:session.sessionId,title,agent,route:{surface:'codex-app',threadId:session.sessionId}};
  }
  if(includeObserved&&session.sourceAgent!=='paseo'&&session.sessionId){
    return {targetId,identity:JSON.stringify([session.sourceAgent,session.sessionId]),title,agent,
      route:{surface:'observed',application:mobileAgentText(session.surfaceLabel,80)??surface}};
  }
  return null;
}
interface Receipt {ref:string;result:Promise<MobileAgentOpenResult>;settledAt:number|null}
/** The rows' share of one reply (the workspace frame is 8,500 bytes with its envelope). */
export const MOBILE_AGENT_REPLY_BYTES=8_000;
const REF_LIMIT=512,RECEIPT_LIMIT=256,RECEIPT_TTL_MS=15*60_000;

/** The Mac side of 「에이전트」. Every read and every open takes fresh evidence; an open never trusts what a list saw. A
 *  requestId answers once, so a retry returns its receipt and never switches windows twice. */
export function createMobileAgentsHost(deps:{
  inventory():Promise<MobileAgentInventory>;
  workrooms():Promise<{sessions:readonly MobileAgentWorkroom[];activity:readonly MobileAgentWorkroomActivity[]}>;
  branch(cwd:string):string|null;
  /** The existing Mac-local navigation to a session's own window (cmux identify, Orca pane binding, ChatGPT thread). */
  navigate(sessionId:string,agent:'claude'|'codex',allowed:()=>boolean):Promise<ContextFocus>;
  navigateClaudeDesktop?(sessionId:string,cwd:string,allowed:()=>boolean):Promise<boolean>;
  navigatePaseoDesktop?(session:PaseoLiveSession,allowed:()=>boolean):Promise<boolean>;
  /** Orca's floating workspace, for a session that runs there. */
  revealOrcaFloating?():Promise<ContextFocus>;
  activateApp(bundleId:string):Promise<boolean>;
  screenFingerprint():Promise<string|null>;
  /** 「에이전트 화면」: the text rows of another app's terminal (Orca, cmux) for this session, or null when it gave none.
   *  Never a capture: a surface without a text screen is answered `no-preview` before this is asked. */
  readScreen?(session:ContextSession,surface:'orca'|'cmux',allowed:()=>boolean):Promise<readonly string[]|null>;
  followupOrca?(sessionId:string,requestId:string,text:string,allowed:()=>boolean,cwd:string):Promise<LiveDesktopTurn|void>;
  readOrcaQuestion?(sessionId:string,allowed:()=>boolean):Promise<OrcaLiveQuestion|null>;
  answerOrcaQuestion?(sessionId:string,question:OrcaLiveQuestion,option:number,allowed:()=>boolean):Promise<ContextOrcaOutcome>;
  paseoQuestion?(session:PaseoLiveSession,targetId:string,input:LivePaseoQuestionInput,allowed:()=>boolean):Promise<LivePaseoQuestionResult>;
  readPaseoReply?(session:PaseoLiveSession,targetId:string,allowed:()=>boolean):Promise<PaseoLiveReply|null>;
  followupPaseo?(owner:string,row:{session:PaseoLiveSession;targetId:string},requestId:string,text:string,allowed:()=>boolean,options?:LiveDesktopSendOptions):Promise<LiveDesktopTurn|undefined>;
  followupDesktop?(owner:string,row:{agent:'codex'|'hermes'|'claude';sessionId:string;targetId:string;title:string;cwd:string;projectCwd?:string},requestId:string,text:string,allowed:()=>boolean,options?:LiveDesktopSendOptions):Promise<LiveDesktopTurn|undefined>;
  hermesDesktopConfiguration?(sessionId:string,cwd:string):{model:string;effort:string}|null;
  paseoDesktopConfiguration?(session:PaseoLiveSession):{model:string;effort:string}|null;
  /** A running Workroom's headless screen rows (src/aiTerminalScreen.ts), or null. */
  workroomScreen?(sessionId:string,targetId:string):Promise<readonly string[]|null>;
  now?():number;
  mint?():string;
}) {
  const now=deps.now??Date.now;
  function desktopTarget(inventory:MobileAgentInventory,row:Owned) {
    const {session,targetId,surface}=row,agent=session.sourceAgent,title=session.threadTitle?.normalize('NFC').trim();
    if ((agent!=='codex'&&agent!=='claude'&&agent!=='hermes')||surface!=='desktop-app'||!title||!session.cwd||!deps.followupDesktop
      ||agent==='codex'&&(session.navigation?.kind!=='chatgpt-thread'||!session.navigation.exact)
      ||agent==='claude'&&(session.navigation?.kind!=='claude-desktop-thread'||!session.navigation.exact)
      ||agent!=='claude'&&inventory.sessions.some(other=>other.sourceAgent===agent&&other.sessionId!==session.sessionId&&other.surfaceKind===session.surfaceKind&&other.threadTitle?.normalize('NFC').trim()===title)) return null;
    const registered=inventory.targets.find(target=>target.targetId===targetId);
    const projectCwd=registered?inventory.canonical(registered.cwd):null;
    return projectCwd?{agent,sessionId:session.sessionId,targetId,title,cwd:session.cwd,projectCwd}:null;
  }
  /** The one app-scoped Control route for an exact Paseo or desktop-app conversation, built on desktopTarget. */
  function scopedFollowup(row:Owned,inventory:MobileAgentInventory) {
    const {session,targetId,surface}=row;
    if(session.sourceAgent==='paseo'){
      if(!deps.followupPaseo)return null;
      return {targetId,bundleId:PASEO_DESKTOP_BUNDLE,send:(owner:string,id:string,text:string,allowed:()=>boolean,options?:LiveDesktopSendOptions)=>
        deps.followupPaseo!(owner,{session,targetId},id,text,allowed,options)};
    }
    const desktop=desktopTarget(inventory,row);
    const bundleId=desktop&&mobileAgentBundle(surface,desktop.agent);
    if(!desktop||!bundleId)return null;
    return {targetId,bundleId,send:(owner:string,id:string,text:string,allowed:()=>boolean,options?:LiveDesktopSendOptions)=>
      deps.followupDesktop!(owner,desktop,id,text,allowed,options)};
  }
  /** Claude in an Orca terminal follows up through Orca; every other exact row uses scopedFollowup. */
  const orcaTerminal=(row:Owned)=>row.session.sourceAgent==='claude'&&row.surface==='orca'&&!!row.session.cwd&&!!deps.followupOrca;
  function canFollowExact(inventory:MobileAgentInventory,row:Owned) {
    return orcaTerminal(row)||!!scopedFollowup(row,inventory);
  }
  async function followExact(owner:string,inventory:MobileAgentInventory,row:Owned,requestId:string,text:string,allowed:()=>boolean,options?:LiveDesktopSendOptions) {
    const {session}=row;
    if(!allowed())throw Error('대화 또는 프로젝트 연결이 변경되었습니다.');
    if(orcaTerminal(row))return deps.followupOrca!(session.sessionId,requestId,text,allowed,session.cwd!);
    const target=scopedFollowup(row,inventory);
    if(!target)throw Error('이 앱에서 입력할 단일 대화를 확인할 수 없습니다. 원래 화면을 열어 이어가세요.');
    return target.send(owner,requestId,text,allowed,options);
  }
  // A generic agent CLI's Workroom (src/genericAgentCli.ts) is this Mac's only: the phone never lists it, reads its screen
  // or opens it (GENERIC_AGENT_CLI_LOCAL_ONLY) — its activity row goes with it.
  const workrooms=async()=>{
    const listed=await deps.workrooms();
    const sessions=listed.sessions.filter(s=>aiTerminalCoreAgent(s.agent)),ids=new Set(sessions.map(s=>s.id));
    return {sessions,activity:listed.activity.filter(a=>ids.has(a.sessionId))};
  };
  const mint=deps.mint??(()=>'ag_'+[...crypto.getRandomValues(new Uint8Array(16))].map(b=>b.toString(16).padStart(2,'0')).join(''));
  const refs=new Map<string,Ref>(),receipts=new Map<string,Receipt>();
  let opening=false;
  const reading=new Set<string>();
  const prune=()=>{
    const t=now();
    for(const [k,r] of refs)if(r.expiresAt<=t)refs.delete(k);
    for(const [k,r] of receipts)if(r.settledAt!==null&&t-r.settledAt>=RECEIPT_TTL_MS)receipts.delete(k);
  };
  const text=(value:unknown,max:number)=>mobileAgentText(value,max);
  const open=async(owner:string,ref:string,grant:MobileAgentGrant,allowed:()=>boolean):Promise<MobileAgentOpenResult>=>{
    const refused=(code:MobileAgentOpenCode)=>normalizeMobileAgentOpen({status:'refused',code});
    const bound=refs.get(ref);
    if(!bound||bound.owner!==owner||bound.expiresAt<=now())return refused('ref-expired');
    const input=await deps.inventory();
    const seen=visibleContextSessions(input.sessions).filter(s=>s.sessionId===bound.sessionId&&s.sourceAgent===bound.agent);
    if(!seen.length)return refused('session-ended');
    const owned=ownedSessions(input,grant).filter(s=>s.session.sessionId===bound.sessionId&&s.session.sourceAgent===bound.agent);
    if(owned.length!==1||owned[0]!.targetId!==bound.targetId||owned[0]!.surface!==bound.surface
      ||paseoRoute(owned[0]!.session)!==bound.paseoRoute)return refused('session-moved');
    const {session,surface,agent}=owned[0]!;
    if(!allowed())throw Error('모바일 작업 권한이 변경되었습니다.');
    if(opening)return refused('busy');
    opening=true;
    const fingerprintReading=Promise.resolve().then(()=>deps.screenFingerprint()).catch(()=>null);
    let brought:Exclude<MobileAgentOpen,'workroom'>='screen';
    try{
      const plan=mobileAgentOpenPlan(session,surface,agent);
      if(session.sourceAgent==='paseo'){
        if(await deps.navigatePaseoDesktop?.(session,allowed))brought='app';
      }else if(plan==='window'&&bound.agent==='claude'&&session.navigation?.kind==='claude-desktop-thread'){
        if(session.cwd&&await deps.navigateClaudeDesktop?.(bound.sessionId,session.cwd,allowed))brought='app';
      }else if(plan==='window'&&session.sourceAgent!=='hermes'){
        const outcome=await deps.navigate(session.sessionId,session.sourceAgent,allowed).catch(()=>({success:false}) as ContextFocus);
        if(outcome.success&&outcome.exact===true)brought='window';
      }else if(plan==='app'&&session.navigation?.kind==='orca-floating-workspace'&&deps.revealOrcaFloating&&allowed()){
        const outcome=await deps.revealOrcaFloating().catch(()=>({success:false}) as ContextFocus);
        if(outcome.success)brought='app';
      }
      // An exact Codex thread request has one navigation attempt. Generic activation could reveal a different thread.
      const requiresExactCodexThread=surface==='desktop-app'&&session.sourceAgent==='codex';
      // A Paseo row's provider label is for discovery and does not select the standalone provider app.
      const bundle=session.sourceAgent==='paseo'?null:mobileAgentBundle(surface,agent);
      if(brought==='screen'&&plan!=='screen'&&!requiresExactCodexThread&&bundle&&allowed()&&await deps.activateApp(bundle).catch(()=>false))brought='app';
    }finally{opening=false;}
    const fingerprint=await fingerprintReading;
    if(!allowed())throw Error('모바일 작업 권한이 변경되었습니다.');
    return normalizeMobileAgentOpen({status:'opened',brought,screenFingerprint:typeof fingerprint==='string'&&/^[0-9a-f]{64}$/.test(fingerprint)?fingerprint:null});
  };

  const screen=async(owner:string,row:{agentRef?:string;sessionId?:string},grant:MobileAgentGrant,allowed:()=>boolean):Promise<MobileAgentScreenResult>=>{
    const refused=(code:MobileAgentScreenCode)=>normalizeMobileAgentScreen({status:'refused',code});
    const stamp=()=>new Date(now()).toISOString();
    const unavailable=(reason:'no-preview'|'unreadable')=>normalizeMobileAgentScreen({status:'unavailable',reason,capturedAt:stamp()});
    const asText=(rows:readonly string[]|null)=>{
      if(!rows||!rows.every(r=>typeof r==='string'))return unavailable('unreadable');
      const {lines,truncated}=mobileAgentScreenLines(rows);
      return normalizeMobileAgentScreen({status:'text',lines,truncated,capturedAt:stamp()});
    };
    if(row.sessionId!==undefined){
      const {sessions}=await workrooms();
      const session=sessions.find(s=>s.id===row.sessionId);
      if(!session)return refused('session-ended');
      if(!grant.has(session.targetId))return refused('session-moved');
      if(!deps.workroomScreen)return unavailable('unreadable');
      if(!allowed())throw Error('모바일 작업 권한이 변경되었습니다.');
      return asText(await deps.workroomScreen(session.id,session.targetId).catch(()=>null));
    }
    const ref=row.agentRef!;
    const bound=refs.get(ref);
    if(!bound||bound.owner!==owner||bound.expiresAt<=now())return refused('ref-expired');
    const input=await deps.inventory();
    if(!visibleContextSessions(input.sessions).some(s=>s.sessionId===bound.sessionId&&s.sourceAgent===bound.agent))return refused('session-ended');
    const owned=ownedSessions(input,grant).filter(s=>s.session.sessionId===bound.sessionId&&s.session.sourceAgent===bound.agent);
    if(owned.length!==1||owned[0]!.targetId!==bound.targetId||owned[0]!.surface!==bound.surface
      ||paseoRoute(owned[0]!.session)!==bound.paseoRoute)return refused('session-moved');
    // The person is looking at this agent: its ref lives on while the screen is read (a new list still replaces it).
    bound.expiresAt=now()+MOBILE_AGENT_REF_TTL_MS;
    const {session,surface}=owned[0]!;
    if(session.sourceAgent==='paseo'){
      if(!deps.readPaseoReply)return unavailable('no-preview');
      const active=()=>allowed()&&refs.get(ref)===bound&&bound.expiresAt>now();
      if(!active())return refused('ref-expired');
      const reply=await deps.readPaseoReply(session,bound.targetId,active).catch(()=>null);
      if(!active())return refused('ref-expired');
      if(reply?.state==='completed')return asText(reply.output.split(/\r?\n/));
      if(reply?.state==='working')return asText(['Paseo의 원래 대화가 작업 중입니다.']);
      if(reply?.state==='needs-attention')return asText(['Paseo의 원래 대화가 입력을 기다리고 있습니다.']);
      return unavailable('unreadable');
    }
    if(session.sourceAgent==='hermes'||(surface!=='orca'&&surface!=='cmux')||!deps.readScreen)return unavailable('no-preview');
    if(!allowed())throw Error('모바일 작업 권한이 변경되었습니다.');
    return asText(await deps.readScreen(session,surface,allowed).catch(()=>null));
  };

  return {
    async managedExternalIdentity(owner:string,ref:string,targetId:string,grant:MobileAgentGrant,allowed:()=>boolean){
      prune();
      const bound=refs.get(ref);
      if(!bound||bound.owner!==owner||bound.targetId!==targetId||!allowed())return null;
      const input=await deps.inventory();
      const seen=ownedSessions(input,grant).filter(row=>row.targetId===bound.targetId&&row.surface===bound.surface
        &&row.session.sourceAgent===bound.agent&&row.session.sessionId===bound.sessionId&&paseoRoute(row.session)===bound.paseoRoute);
      if(seen.length!==1||refs.get(ref)!==bound||bound.expiresAt<=now()||!allowed())return null;
      return managedExternalSession(seen[0]!);
    },
    async paseoQuestion(owner:string,ref:string,grant:MobileAgentGrant,allowed:()=>boolean,input:LivePaseoQuestionInput){
      prune();
      const bound=refs.get(ref);
      if(!deps.paseoQuestion||!bound||bound.owner!==owner||bound.agent!=='paseo'||bound.surface!=='desktop-app')return null;
      const inventory=await deps.inventory();
      const rows=ownedSessions(inventory,grant).filter(row=>row.session.sessionId===bound.sessionId&&row.session.sourceAgent==='paseo');
      const session=rows.length===1&&rows[0]!.targetId===bound.targetId?rows[0]!.session:null;
      const live=()=>allowed()&&refs.get(ref)===bound&&bound.expiresAt>now();
      if(session?.sourceAgent!=='paseo'||paseoRoute(session)!==bound.paseoRoute||!live())return null;
      return deps.paseoQuestion(session,bound.targetId,input,live);
    },
    async paseoReply(owner:string,ref:string,grant:MobileAgentGrant,allowed:()=>boolean){
      prune();
      const bound=refs.get(ref);
      if(!deps.readPaseoReply||!bound||bound.owner!==owner||bound.agent!=='paseo'||bound.surface!=='desktop-app')return null;
      const active=()=>allowed()&&refs.get(ref)===bound&&bound.expiresAt>now();
      if(!active())return null;
      const inventory=await deps.inventory();
      const rows=ownedSessions(inventory,grant).filter(row=>row.session.sessionId===bound.sessionId&&row.session.sourceAgent==='paseo');
      const session=rows.length===1&&rows[0]!.targetId===bound.targetId?rows[0]!.session:null;
      if(session?.sourceAgent!=='paseo'||paseoRoute(session)!==bound.paseoRoute||!active())return null;
      const result=await deps.readPaseoReply(session,bound.targetId,active);
      return active()?result??{state:'unavailable'} as const:null;
    },
    supportsDesktopConfiguration(row:MobileAgentRow){
      const bound=row.kind==='external'?refs.get(row.ref):undefined;
      return !!bound&&bound.expiresAt>now()&&bound.surface==='desktop-app'
        &&(bound.agent==='claude'||bound.agent==='hermes'||bound.agent==='paseo'&&!!deps.paseoDesktopConfiguration);
    },
    async desktopSessionConfiguration(owner:string,ref:string,grant:MobileAgentGrant,allowed:()=>boolean){
      const bound=refs.get(ref);
      if(!bound||bound.owner!==owner||bound.agent==='codex'||bound.surface!=='desktop-app'||bound.expiresAt<=now()||!allowed())
        throw Error('현재 라이브 목록에서 외부 데스크톱 대화를 다시 선택하세요.');
      const input=await deps.inventory();
      const rows=ownedSessions(input,grant).filter(row=>row.session.sessionId===bound.sessionId&&row.session.sourceAgent===bound.agent&&row.surface==='desktop-app');
      const session=rows.length===1&&rows[0]!.targetId===bound.targetId?rows[0]!.session:undefined;
      if(!session?.cwd||paseoRoute(session)!==bound.paseoRoute||bound.agent==='claude'&&(session.navigation?.kind!=='claude-desktop-thread'||!session.navigation.exact)
        ||!allowed()||refs.get(ref)!==bound||bound.expiresAt<=now())throw Error('원래 데스크톱 대화 또는 프로젝트 연결이 변경되었습니다.');
      const configured=session.sourceAgent==='paseo'?deps.paseoDesktopConfiguration?.(session):
        bound.agent==='claude'?input.claudeDesktopSettings?.get(bound.sessionId):deps.hermesDesktopConfiguration?.(bound.sessionId,session.cwd);
      return configured?{model:configured.model,current:configured.effort,title:session.threadTitle??''}:null;
    },
    supportsNativeCodexEffort(row:MobileAgentRow){
      const bound=row.kind==='external'?refs.get(row.ref):undefined;
      return !!bound&&bound.expiresAt>now()&&bound.agent==='codex'&&bound.surface==='desktop-app';
    },
    async codexEffortTarget(owner:string,ref:string,grant:MobileAgentGrant,allowed:()=>boolean){
      const bound=refs.get(ref);
      if(!bound||bound.owner!==owner||bound.expiresAt<=now()||bound.agent!=='codex'||bound.surface!=='desktop-app'||!allowed())
        throw Error('현재 라이브 목록에서 Codex 데스크톱 대화를 다시 선택하세요.');
      const input=await deps.inventory();
      const rows=ownedSessions(input,grant).filter(row=>row.targetId===bound.targetId&&row.session.sessionId===bound.sessionId&&row.session.sourceAgent==='codex'&&row.surface==='desktop-app');
      const session=rows.length===1?rows[0]?.session:undefined,title=session?.threadTitle?.normalize('NFC').trim();
      if(!session||session.navigation?.kind!=='chatgpt-thread'||!session.navigation.exact||!title||!allowed()||refs.get(ref)!==bound||bound.expiresAt<=now()
        ||input.sessions.some(other=>other.sourceAgent==='codex'&&other.sessionId!==session.sessionId&&other.surfaceKind==='desktop-app'&&other.threadTitle?.normalize('NFC').trim()===title))
        throw Error('이 프로젝트에 속한 원래 Codex 대화를 하나로 확인할 수 없습니다.');
      return {sessionId:bound.sessionId,title,active:()=>allowed()&&refs.get(ref)===bound&&bound.expiresAt>now()};
    },
    supportsFollowup(row:MobileAgentRow){
      const bound=row.kind==='external'?refs.get(row.ref):undefined;
      return !!bound&&bound.expiresAt>now()&&bound.canFollowUp;
    },
    async orcaQuestion(owner:string,ref:string,grant:MobileAgentGrant,allowed:()=>boolean,
      input:{observe:true}|{question:OrcaLiveQuestion;option:number}){
      prune();
      const bound=refs.get(ref);
      if(!bound||bound.owner!==owner||bound.surface!=='orca'||bound.agent!=='claude')return null;
      const inventory=await deps.inventory();
      const rows=ownedSessions(inventory,grant).filter(row=>row.session.sessionId===bound.sessionId&&row.session.sourceAgent==='claude');
      const live=()=>allowed()&&refs.get(ref)===bound&&bound.expiresAt>now();
      if(rows.length!==1||rows[0]!.targetId!==bound.targetId||rows[0]!.surface!=='orca'||!live())return null;
      if('observe' in input)return await deps.readOrcaQuestion?.(bound.sessionId,live)??null;
      return await deps.answerOrcaQuestion?.(bound.sessionId,input.question,input.option,live)??null;
    },
    async followup(owner:string,ref:string,requestId:string,text:string,grant:MobileAgentGrant,allowed:()=>boolean):Promise<LiveDesktopTurn|void>{
      prune();
      const bound=refs.get(ref);
      if(!bound||bound.owner!==owner||bound.expiresAt<=now())throw Error('원래 대화를 에이전트 목록에서 다시 확인하세요.');
      const inventory=await deps.inventory();
      const rows=ownedSessions(inventory,grant).filter(row=>row.session.sessionId===bound.sessionId&&row.session.sourceAgent===bound.agent);
      const live=()=>allowed()&&refs.get(ref)===bound&&bound.expiresAt>now();
      if(rows.length!==1||rows[0]!.targetId!==bound.targetId||rows[0]!.surface!==bound.surface
        ||paseoRoute(rows[0]!.session)!==bound.paseoRoute||!live())throw Error('대화 또는 프로젝트 연결이 변경되었습니다.');
      return followExact(owner,inventory,rows[0]!,requestId,text,live);
    },
    /** MCP uses the stable number, but dispatches only through an exact app-scoped Control route. */
    resolveManagedFollowup(inventory:MobileAgentInventory,grant:MobileAgentGrant,storeId:string,projectId:string,number:string){
      const matches=ownedSessions(inventory,grant).filter(row=>{
        const candidate=managedExternalSession(row,true);
        return candidate&&managedSessionNumber(storeId,projectId,candidate)===number;
      });
      return matches.length===1?scopedFollowup(matches[0]!,inventory):null;
    },
    supportsManagedFollowup(row:Owned,inventory:MobileAgentInventory){
      return !!scopedFollowup(row,inventory);
    },
    canFollowExact,
    desktopTarget,
    followExact,
    scopedFollowup,
    /** One agent's screen as bounded text. One read per phone at a time: a second one while the first runs is `busy`. */
    async screen(owner:string,row:{agentRef?:string;sessionId?:string},grant:MobileAgentGrant,allowed:()=>boolean):Promise<MobileAgentScreenResult>{
      prune();
      if((row.agentRef===undefined)===(row.sessionId===undefined))throw Error('에이전트를 하나만 고르세요.');
      if(reading.has(owner)||reading.size>=16)return normalizeMobileAgentScreen({status:'refused',code:'busy'});
      reading.add(owner);
      try{return await screen(owner,row,grant,allowed);}finally{reading.delete(owner);}
    },
    async list(owner:string,grant:MobileAgentGrant,kind:'all'|'external'='all'):Promise<MobileAgents>{
      const [input,listedWorkrooms]=await Promise.all([deps.inventory(),kind==='all'?workrooms():null]);
      const t=now();
      const candidates:{row:MobileAgentRow;cwd:string|null|undefined;binding?:Ref}[]=[];
      const project=(targetId:string)=>grant.get(targetId)!;
      const cwdOf=new Map(input.targets.map(target=>[target.targetId,target.cwd]));
      const branches=new Map<string,string|null>();
      const branchOf=(cwd:string|null|undefined)=>{
        if(!cwd)return null;
        if(!branches.has(cwd))branches.set(cwd,text(deps.branch(cwd),MOBILE_AGENT_BRANCH_MAX));
        return branches.get(cwd)??null;
      };
      const titles=new Map<string,string>();
      if(listedWorkrooms)for(const s of input.sessions)if(s.workroomSessionId&&s.threadTitle&&!titles.has(s.workroomSessionId))titles.set(s.workroomSessionId,s.threadTitle);
      const activity=new Map(listedWorkrooms?.activity.map(a=>[a.sessionId,a]));
      for(const session of listedWorkrooms?.sessions??[]){
        if(!grant.has(session.targetId))continue;
        const current=activity.get(session.id);
        const state=workroomState(current?.state);
        if(!state)continue;
        const since=current?.since??Date.parse(session.createdAt);
        candidates.push({cwd:cwdOf.get(session.targetId),row:{ref:session.id,kind:'workroom',projectId:project(session.targetId).controlId,
          project:text(project(session.targetId).name,MOBILE_AGENT_PROJECT_MAX)??'프로젝트',agent:mobileAgentName(session.agent),surface:'workroom',state,
          title:text(titles.get(session.id),MOBILE_AGENT_TITLE_MAX),branch:null,
          ageSeconds:Number.isFinite(since)?Math.min(7*86_400,Math.max(0,Math.floor((t-since)/1000))):0,open:'workroom'}});
      }
      prune();
      // A new list replaces this phone's earlier refs: only what the person is looking at can open.
      for(const [k,r] of refs)if(r.owner===owner)refs.delete(k);
      const desktopTitles=new Map<string,string|null>();
      if(deps.followupDesktop)for(const session of input.sessions){
        const title=session.threadTitle?.normalize('NFC').trim();
        if(session.surfaceKind!=='desktop-app'||!title)continue;
        const key=JSON.stringify([session.sourceAgent,title]);
        desktopTitles.set(key,desktopTitles.has(key)&&desktopTitles.get(key)!==session.sessionId?null:session.sessionId);
      }
      for(const {session,targetId,surface,agent} of ownedSessions(input,grant)){
        const title=session.threadTitle?.normalize('NFC').trim();
        const exactClaude=agent==='claude'&&session.navigation?.kind==='claude-desktop-thread'&&session.navigation.exact===true;
        const titleMatch=!!title&&desktopTitles.get(JSON.stringify([agent,title]))===session.sessionId;
        const canFollowUp=(agent==='claude'&&surface==='orca'&&!!deps.followupOrca)
          ||(session.sourceAgent==='paseo'&&!!deps.followupPaseo)
          ||(surface==='desktop-app'&&!!deps.followupDesktop&&!!title&&(exactClaude
            ||titleMatch&&(agent==='hermes'||agent==='codex'&&session.navigation?.kind==='chatgpt-thread'&&session.navigation.exact===true)));
        const route=paseoRoute(session);
        const linked=session.sourceAgent==='paseo'&&!!session.paseo.linked;
        const displayTitle=linked&&title?`Paseo · ${session.surfaceDetail??'SSH'} · ${title.replace(/^Paseo · /,'')}`:session.threadTitle;
        const binding={owner,sessionId:session.sessionId,agent:session.sourceAgent,targetId,surface,expiresAt:t+MOBILE_AGENT_REF_TTL_MS,canFollowUp,paseoRoute:route};
        candidates.push({cwd:linked?undefined:session.cwd,binding,row:{ref:'',kind:'external',projectId:project(targetId).controlId,project:text(project(targetId).name,MOBILE_AGENT_PROJECT_MAX)??'프로젝트',
          agent,surface,state:session.sourceAgent==='paseo'?session.paseo.status:session.ageMs<MOBILE_AGENT_WORKING_MS?'working':'idle',title:text(displayTitle,MOBILE_AGENT_TITLE_MAX),
          branch:null,ageSeconds:Math.min(7*86_400,Math.floor(session.ageMs/1000)),open:mobileAgentOpenPlan(session,surface,agent)}});
      }
      candidates.sort(({row:a},{row:b})=>rank[a.state]-rank[b.state]||a.ageSeconds-b.ageSeconds);
      // Rank the complete inventory, then do branch lookups and mint refs only for the bounded reply.
      const kept:MobileAgentRow[]=[];let bytes=64;
      const encoder=new TextEncoder();
      for(const {row,cwd,binding} of candidates){
        if(kept.length>=MOBILE_AGENT_LIMIT)break;
        if(binding&&refs.size>=REF_LIMIT)continue;
        if(binding){row.ref=mint();while(refs.has(row.ref))row.ref=mint();}
        row.branch=branchOf(cwd);
        const size=encoder.encode(JSON.stringify(row)).length+1;
        if(bytes+size>MOBILE_AGENT_REPLY_BYTES)break;
        if(binding)refs.set(row.ref,binding);
        kept.push(row);bytes+=size;
      }
      return normalizeMobileAgents({rows:kept});
    },
    async open(owner:string,ref:string,requestId:string,grant:MobileAgentGrant,allowed:()=>boolean):Promise<MobileAgentOpenResult>{
      prune();
      const key=`${owner}\u0000${requestId}`,prior=receipts.get(key);
      if(prior)return prior.ref===ref?prior.result:normalizeMobileAgentOpen({status:'refused',code:'request-reused'});
      if(receipts.size>=RECEIPT_LIMIT)throw Error('Mac이 처리 중인 열기 요청이 많습니다. 잠시 후 다시 누르세요.');
      const receipt:Receipt={ref,result:open(owner,ref,grant,allowed),settledAt:null};
      receipts.set(key,receipt);
      // A failure is answered as a failure, never retried here: the Mac may already have switched windows.
      receipt.result.then(()=>{receipt.settledAt=now();},()=>{receipt.settledAt=now();});
      return receipt.result;
    },
  };
}

/** The branch a folder is on, read from its `.git` (a folder, or a linked worktree's `gitdir:` file) without running git. */
export function readGitBranch(cwd:string,read:(path:string)=>string|null):string|null {
  let dir=cwd;
  for(let depth=0;depth<24;depth++){
    const dotGit=`${dir}/.git`;
    const pointer=read(dotGit);
    const head=pointer!==null&&pointer.startsWith('gitdir:')
      ? read(`${(()=>{const p=pointer.slice(7).trim();return isAbsolute(p)?p:`${dir}/${p}`;})()}/HEAD`)
      : read(`${dotGit}/HEAD`);
    if(head!==null){
      const line=head.trim();
      const branch=/^ref: refs\/heads\/(.+)$/.exec(line)?.[1];
      if(branch)return branch;
      return /^[0-9a-f]{40,64}$/.test(line)?line.slice(0,7):null;
    }
    const parent=dir.replace(/\/[^/]+\/?$/,'');
    if(!parent||parent===dir)return null;
    dir=parent;
  }
  return null;
}
