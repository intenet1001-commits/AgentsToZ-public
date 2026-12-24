import React,{useCallback,useEffect,useRef,useState} from 'react';
import type {AgentsToZBotListView,AgentsToZBotOpenResult} from './agentstozBotHost';
import {openAgentstozBotsWindow} from './agentstozBotsWindow';
import {BOT_AGENTS,botAutoIsBypass,botLaunchSupport,MAX_BOT_INSTRUCTIONS_BYTES,MAX_BOT_NAME_LENGTH,type BotAgent,type BotApproval,type BotHermesVariant,type BotToolset} from './agentstozBotContract';

/**
 * 아젠투지 설정 → 아젠투지봇 (docs/plans/agentstoz-bot-2026-11-07/PLAN.md §7). Loaded only when the section is opened
 * (ControlProfilePanel imports it lazily). One row per bot: name, scope, one status line and one button; the form
 * below makes a bot in one screen. Every answer comes from the host — the screen never decides what a bot can do.
 */
type Request=(path:string,body?:unknown,signal?:AbortSignal)=>Promise<any>;
export type BotScopeProject={projectId:string;projectName:string};
const button='min-h-11 rounded-xl border border-[var(--line)] px-4 py-2 text-sm disabled:opacity-50';
const field='mt-1 block min-h-11 w-full rounded-xl border border-[var(--line)] bg-transparent px-3 py-2 text-base';
const AGENT_NAMES:Record<BotAgent,string>={claude:'Claude',codex:'Codex',hermes:'Hermes',agy:'Antigravity'};
const TOOLSET_NAMES:Record<BotToolset,string>={read:'읽기',app:'앱 동작',project:'프로젝트 작업',general:'범용'};
const APPROVAL_NAMES:Record<BotApproval,string>={auto:'알아서',all:'전부 허용',ask:'매번 묻기'};
/**
 * What 「사용」 off really does (AGENTSTOZ_BOT_OFF in agentstozBotHost/Conversations/Bots/Routines): no new conversation or
 * terminal, no tool call from a conversation already open, and its routines stop (they are not switched back on with the bot). The bot, its settings and its conversations stay. The old 「끄기」
 * button said none of this (2026-12-11, owner: "이게 무슨 기능인지 명확하지 않다").
 */
export const BOT_OFF_EXPLAINED='끄면 새 대화·터미널을 열 수 없고, 열려 있는 대화에서도 이 봇의 도구가 멈추며 켜 둔 루틴은 꺼집니다. 봇 설정과 대화 기록은 남습니다(루틴은 봇을 다시 켠 뒤 따로 켭니다).';
const BOT_TURNED_OFF='봇을 껐습니다. 열려 있던 대화 창은 그대로지만 이 봇의 도구는 더 실행하지 않습니다.';
const READ_FAILED='봇 목록을 읽지 못했습니다. 접었다 다시 펼치면 다시 읽습니다.';
const readable=(error:unknown,fallback:string)=>{const message=error instanceof Error?error.message:'';return /[가-힣]/.test(message)?message:fallback;};
const utf8=(value:string)=>new TextEncoder().encode(value).length;

/** One status line for a bot, here and in the 아젠투지봇 대화 창 (src/AgentsToZBotChatApp.tsx). */
export function botStatusLine(bot:AgentsToZBotListView){
 // 「범용 · 범용」 says nothing twice: a general bot with the general toolset is just 범용.
 const what=[bot.scopeName,...(bot.scope.kind==='general'&&bot.toolset==='general'?[]:[TOOLSET_NAMES[bot.toolset]]),AGENT_NAMES[bot.brain.agent],
  ...(bot.toolset==='general'?[APPROVAL_NAMES[bot.approval]]:[])].join(' · ');
 if(!bot.enabled)return `${what} · 꺼짐`;
 if(!bot.launch.ok)return `${what} · ${bot.launch.reason}`;
 return `${what} · ${bot.session?'대화 열림':'준비됨'}`;
}

export function AgentsToZBotsPanel({request,onOpened}:{request:Request;onOpened?:(result:AgentsToZBotOpenResult)=>void}){
 const [bots,setBots]=useState<AgentsToZBotListView[]|null>(null),[projects,setProjects]=useState<BotScopeProject[]>([]),[problem,setProblem]=useState('');
 const [busy,setBusy]=useState<string|null>(null),[notice,setNotice]=useState<{botId:string;text:string;alert?:boolean}|null>(null);
 const alive=useRef(true);useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 const read=useCallback(async(signal?:AbortSignal)=>{
  try{const r=await request('bots',undefined,signal);if(!alive.current)return;if(!Array.isArray(r.bots))throw new Error(READ_FAILED);setBots(r.bots);setProjects(Array.isArray(r.projects)?r.projects:[]);setProblem('');}
  catch(e){if(alive.current)setProblem(readable(e,READ_FAILED));}
 },[request]);
 useEffect(()=>{const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15_000);void read(controller.signal);return()=>{clearTimeout(timer);controller.abort();};},[read]);
 const act=async(bot:AgentsToZBotListView,kind:'open'|'toggle')=>{
  if(busy)return;setBusy(bot.botId);setNotice(null);
  try{
   if(kind==='open'){
    const r=await request('bots',{action:'open',bot:{botId:bot.botId,expectedRevision:bot.revision}});
    if(alive.current){setNotice({botId:bot.botId,text:[r.opened.message,...r.opened.warnings].join('\n')});onOpened?.(r.opened);}
   }else{
    await request('bots',{action:'update',bot:{botId:bot.botId,expectedRevision:bot.revision,enabled:!bot.enabled}});
    if(alive.current)setNotice({botId:bot.botId,text:bot.enabled?BOT_TURNED_OFF:'봇을 켰습니다. 대화 창과 터미널을 다시 열 수 있습니다.'});
   }
   await read();
  }catch(e){if(alive.current)setNotice({botId:bot.botId,text:readable(e,'봇 작업을 완료하지 못했습니다. 목록을 다시 읽으세요.'),alert:true});await read();}
  finally{if(alive.current)setBusy(null);}
 };
 return <div data-testid="control-profile-bots-panel">
  <p className="mt-1 text-xs">봇 하나 = 이름 · 범위(범용 또는 프로젝트 하나) · 쓸 AI · 도구 묶음 · 지침. 범용 봇은 이 Mac과 커뮤니티 다른 Mac의 프로젝트까지 다룹니다 — 다른 Mac의 일은 그 Mac의 OPS가 그 Mac의 권한으로 맡습니다. 대화는 「아젠투지 대화」에서 하고, 봇은 이 Mac의 워크룸 세션에서 일합니다. Grok Bot·Vooy 같은 바깥 AI 비서는 「AI 연결 (MCP)」에서 연결합니다.</p>
  {problem&&<p role="alert" className="mt-2 text-sm text-red-500">{problem}</p>}
  {bots===null&&!problem&&<p className="mt-2 text-sm">불러오는 중…</p>}
  {bots?.length===0&&<p className="mt-2 text-sm" data-testid="control-profile-bots-empty">아직 봇이 없습니다. 아래에서 만드세요.</p>}
  {bots&&bots.length>0&&<ul className="mt-2 space-y-2">{bots.map(bot=>{
   const usable=bot.enabled&&bot.launch.ok;
   return <li key={bot.botId} className="rounded-lg border border-[var(--line)] p-2" data-testid="control-profile-bot-row">
    <div className="flex flex-wrap items-center justify-between gap-2">
     <div className="min-w-0"><strong className="break-words">{bot.name}</strong><p className="break-words text-xs" data-testid="control-profile-bot-status">{botStatusLine(bot)}</p></div>
     <div className="flex flex-wrap gap-2">
      <button type="button" className={button} data-testid="control-profile-bot-chat" disabled={!!busy||!usable} onClick={()=>{setNotice(null);void openAgentstozBotsWindow(bot.botId).catch(e=>setNotice({botId:bot.botId,text:readable(e,'대화 창을 열지 못했습니다.'),alert:true}));}}>대화 창 열기</button>
      <button type="button" className={button} data-testid="control-profile-bot-open" disabled={!!busy||!usable} onClick={()=>void act(bot,'open')}>{bot.session?'터미널 보기':'터미널에서 열기'}</button>
      <button type="button" role="switch" aria-checked={bot.enabled} aria-describedby={`bot-use-${bot.botId}`} className={`${button} inline-flex items-center gap-2`} data-testid="control-profile-bot-toggle" disabled={!!busy} onClick={()=>void act(bot,'toggle')}>
       <span aria-hidden="true" className={`relative inline-block h-5 w-9 shrink-0 rounded-full transition-colors ${bot.enabled?'bg-[var(--accent)]':'bg-[var(--line)]'}`}><span className={`absolute top-0.5 h-4 w-4 rounded-full bg-[var(--surface)] transition-all ${bot.enabled?'left-[18px]':'left-0.5'}`}/></span>
       <span>사용</span>
      </button>
     </div>
    </div>
    <p id={`bot-use-${bot.botId}`} className="mt-1 text-xs text-[var(--ink-3)]" data-testid="control-profile-bot-use-help">{bot.enabled?BOT_OFF_EXPLAINED:'꺼져 있어 대화 창·터미널을 열 수 없습니다. 「사용」을 켜면 설정과 대화 기록 그대로 이어 씁니다. 루틴은 켠 뒤 따로 켭니다.'}</p>
    {notice?.botId===bot.botId&&<p role={notice.alert?'alert':'status'} className={`mt-2 whitespace-pre-line text-sm${notice.alert?' text-red-500':''}`}>{notice.text}</p>}
   </li>;})}</ul>}
  {bots&&<BotCreateForm request={request} projects={projects} disabled={!!busy} onCreated={()=>void read()}/>}
 </div>;
}

export function BotCreateForm({request,projects,disabled,onCreated}:{request:Request;projects:BotScopeProject[];disabled:boolean;onCreated:(botId:string)=>void}){
 const [scope,setScope]=useState('general'),[toolset,setToolset]=useState<BotToolset>('general'),[agent,setAgent]=useState<BotAgent>('claude');
 const [variant,setVariant]=useState<BotHermesVariant>('default'),[approval,setApproval]=useState<BotApproval>('auto');
 const [name,setName]=useState(''),[instructions,setInstructions]=useState(''),[busy,setBusy]=useState(false),[result,setResult]=useState<{text:string;alert?:boolean}|null>(null);
 const alive=useRef(true);useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 const support=botLaunchSupport(toolset,agent);
 const tooLong=utf8(instructions)>MAX_BOT_INSTRUCTIONS_BYTES;
 const create=async()=>{
  if(busy||!support.ok||tooLong)return;setBusy(true);setResult(null);
  try{
   const bot={name,toolset,scope:scope==='general'?{kind:'general'}:{kind:'project',projectId:scope},brain:agent==='hermes'&&variant!=='default'?{agent,hermesVariant:variant}:{agent},
    ...(instructions.trim()?{instructions}:{}),...(toolset==='general'?{approval}:{})};
   const r=await request('bots',{action:'create',bot});
   if(alive.current){setResult({text:`「${r.bot.name}」 봇을 만들었습니다. 위 목록에서 「대화 창 열기」를 누르세요.`});setName('');setInstructions('');onCreated(r.bot.botId);}
  }catch(e){if(alive.current)setResult({text:readable(e,'봇을 만들지 못했습니다.'),alert:true});}
  finally{if(alive.current)setBusy(false);}
 };
 return <fieldset className="mt-3 rounded-lg border border-[var(--line)] p-3" disabled={disabled||busy} data-testid="control-profile-bot-create">
  <legend className="px-1 text-sm font-semibold">봇 만들기</legend>
  <label className="block text-sm">범위<select aria-label="봇 범위" className={field} value={scope} onChange={e=>setScope(e.target.value)}>
   <option value="general">범용 — 프로젝트를 정하지 않음</option>
   {projects.map(project=><option key={project.projectId} value={project.projectId}>{project.projectName}</option>)}
  </select></label>
  <div className="mt-2 text-sm" role="radiogroup" aria-label="도구 묶음">도구 묶음
   {(['read','general','app','project'] as BotToolset[]).map(option=>{const opens=option==='read'||option==='general';return <label key={option} className="mt-1 flex min-h-11 items-center gap-2">
    <input type="radio" name="bot-toolset" value={option} checked={toolset===option} disabled={!opens} onChange={()=>setToolset(option)}/>
    <span>{TOOLSET_NAMES[option]}{option==='read'?' — 이 Mac의 상태·기억 참고·git 읽기만. 셸·파일 쓰기 없음':option==='general'?' — 아젠투지 OPS 도구 전체(다른 Mac은 커뮤니티 OPS 요청)':' — 다음 단계에서 엽니다'}</span></label>;})}
  </div>
  <label className="mt-2 block text-sm">쓸 AI<select aria-label="봇이 쓸 AI" className={field} value={agent} onChange={e=>setAgent(e.target.value as BotAgent)}>
   {BOT_AGENTS.map(option=>{const ok=botLaunchSupport(toolset,option).ok;return <option key={option} value={option} disabled={!ok}>{AGENT_NAMES[option]}{ok?'':' (이 묶음은 아직 확인 전)'}</option>;})}
  </select></label>
  {agent==='hermes'&&<label className="mt-2 block text-sm">Hermes 실행 방식<select aria-label="Hermes 실행 방식" className={field} value={variant} onChange={e=>setVariant(e.target.value as BotHermesVariant)}>
   <option value="default">Hermes 기본 설정</option><option value="claude">Hermes · Claude</option><option value="codex">Hermes · Codex</option></select></label>}
  {!support.ok&&<p role="alert" className="mt-1 text-sm text-red-500">{support.reason}</p>}
  {toolset==='general'&&<div className="mt-2 text-sm" role="radiogroup" aria-label="승인 방식">승인 방식
   {(['auto','all','ask'] as BotApproval[]).map(option=><label key={option} className="mt-1 flex min-h-11 items-center gap-2">
    <input type="radio" name="bot-approval" value={option} checked={approval===option} onChange={()=>setApproval(option)}/>
    <span>{APPROVAL_NAMES[option]}{option==='auto'?(botAutoIsBypass(agent)?' — 이 AI에는 안전장치가 없어 전부 허용과 같습니다':' — 묻지 않고 하되 이 AI의 안전장치 안에서'):option==='all'?' — 묻지도 막지도 않습니다':' — 명령마다 묻습니다'}</span></label>)}
   <p className="mt-1 text-xs" data-testid="control-profile-bot-shell-warning">이 봇은 이 Mac에서 사람의 계정으로 명령을 실행할 수 있습니다. 범위는 안내일 뿐 보안 경계가 아닙니다.</p>
  </div>}
  <label className="mt-2 block text-sm">이름<input aria-label="봇 이름" className={field} maxLength={MAX_BOT_NAME_LENGTH} value={name} onChange={e=>setName(e.target.value)}/></label>
  <label className="mt-2 block text-sm">지침 (선택)<textarea aria-label="봇 지침" className={field} rows={4} value={instructions} onChange={e=>setInstructions(e.target.value)}/></label>
  <p className={`mt-1 text-xs${tooLong?' text-red-500':''}`}>지침은 봇에게 주는 글입니다. 도구를 늘리지 않습니다. {utf8(instructions).toLocaleString('en-US')} / {MAX_BOT_INSTRUCTIONS_BYTES.toLocaleString('en-US')}바이트</p>
  <button type="button" className={`${button} mt-2`} data-testid="control-profile-bot-create-button" disabled={!name.trim()||!support.ok||tooLong} onClick={()=>void create()}>만들기</button>
  {result&&<p role={result.alert?'alert':'status'} className={`mt-2 text-sm${result.alert?' text-red-500':''}`}>{result.text}</p>}
 </fieldset>;
}
