import {useEffect,useRef,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {MAC_SETUP_TOOLS,macSetupPrerequisites,macSetupHandoff,macSetupPlanSummary,macSetupPending,type MacSetupView,type MacSetupToolId,type MacSetupState,type MacSetupInventory} from './macSetupCatalog';
/** Fixed sign-up pages only. Making the account while the installers run saves the wait at the next step. */
const SIGN_UP_WHILE_WAITING=[{id:'github',label:'GitHub 계정 만들기',url:'https://github.com/signup'},{id:'supabase',label:'Supabase 계정 만들기',url:'https://supabase.com/dashboard/sign-up'}] as const;
const AI_TOOLS = ['codex','claude','agy','hermes'] as const;
const COMPACT_TOOLS = [
  {id:'codex',label:'Codex로 작업'},
  {id:'claude',label:'Claude로 작업'},
  {id:'agy',label:'Antigravity로 작업'},
  {id:'hermes',label:'Hermes로 작업'},
  {id:'git',label:'Git으로 버전 관리'},
  {id:'github',label:'GitHub에 소스 보관'},
  {id:'supabase',label:'Supabase로 동기화'},
  {id:'vercel',label:'Vercel로 웹 배포'},
] as const satisfies readonly {id:MacSetupToolId;label:string}[];
import {writeOnboardingClipboard} from './onboardingClipboard';
const button='min-h-11 rounded-xl border border-[var(--line)] px-4 py-2 text-sm disabled:opacity-50';
const labels:Record<MacSetupState,string>={unknown:'미확인',missing:'설치 필요',installed:'실행 확인됨',running:'앱 실행 확인됨',checking:'확인 중',installing:'설치 중','needs-action':'사용자 확인 필요',failed:'확인 실패',cancelled:'중지됨'};
const statusLabel=(id:MacSetupToolId,state:MacSetupState)=>id.endsWith('-app')&&state==='installed'?'설치됨 · 실행 확인 필요':labels[state];
export type MacSetupTransport=(body:Record<string,unknown>)=>Promise<{status:number;body:any}>;
const native:MacSetupTransport=body=>invoke('onboarding_management_request',{tool:'mac-setup',body});
/** Works before any AI exists. The host, rather than this view, owns the durable queue. */
/** `focusedName`: the plain name of the one program being prepared, shown instead of its technical label (「연결 프로그램」). */
export function MacSetupPanel({transport=native,initialSelected,primaryLabel,compact=false,focusedTool,focusedName,onPrepared,onSelectionChange}:{transport?:MacSetupTransport;initialSelected?:MacSetupToolId[];primaryLabel?:string;compact?:boolean;focusedTool?:MacSetupToolId;focusedName?:string;onPrepared?:()=>void;onSelectionChange?:(ids:MacSetupToolId[])=>void}){
  const [view,setView]=useState<MacSetupView|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
  const [inventory,setInventory]=useState<MacSetupInventory|null>(null),[detecting,setDetecting]=useState(true);
  const [showInventory,setShowInventory]=useState(true);
  const [showReceipt,setShowReceipt]=useState(false);
  const [selected,setSelected]=useState<MacSetupToolId[]>(()=>focusedTool?[focusedTool]:[...new Set(initialSelected??MAC_SETUP_TOOLS.map(t=>t.id))]);
  function selectTools(next:MacSetupToolId[]) {
    setShowReceipt(false);
    setSelected(next);
    onSelectionChange?.(next);
  }
  function select(id: MacSetupToolId, checked: boolean) {
    selectTools(checked ? [...new Set([...selected,id])] : selected.filter(tool => tool !== id));
  }
  const signupLinks = compact ? SIGN_UP_WHILE_WAITING.filter(link => selected.includes(link.id)) : [];
  const [handoff,setHandoff]=useState('');const lock=useRef(false),alive=useRef(true);
  const request=async(body:Record<string,unknown>)=>{const r=await transport(body);if(r.status!==200||r.body.success!==true)throw Error(r.body.error??'준비 상태를 읽지 못했습니다. 같은 요청 결과를 다시 확인하세요.');return r.body;};
  const read=async(body:Record<string,unknown>)=>{const result=await request(body);if(alive.current)setView(result.view);return result.view as MacSetupView;};
  useEffect(()=>{
    alive.current=true;
    let current=true;
    setInventory(null);
    setDetecting(true);
    setShowInventory(true);
    async function detect(){
      try{
        const initial=await request({operation:'status'});
        if(!current)return;
        setView(initial.view);
        if(initial.view.active){setShowReceipt(true);return;}
        if(initial.supported===false)return;
        const result=await request({operation:'inventory',...(focusedTool?{tool:focusedTool}:{})});
        if(current)setInventory(result.inventory);
      }catch(e){
        if(current&&!lock.current)setMessage(e instanceof Error?e.message:'이 Mac의 프로그램을 확인하지 못했습니다.');
      }finally{
        if(current)setDetecting(false);
      }
    }
    void detect();
    return()=>{current=false;alive.current=false;};
  },[transport,focusedTool]);
  useEffect(()=>{
    if(!view?.active)return;let timer:ReturnType<typeof setTimeout>,current=true;
    const poll=async()=>{if(!current)return;if(!document.hidden)await read({operation:'status'}).catch(()=>{if(current)setMessage('결과를 읽지 못했습니다. 같은 요청 결과를 다시 확인하세요. 새 설치를 시작하지 않았습니다.');});if(current)timer=setTimeout(poll,2000);};
    timer=setTimeout(poll,1000);return()=>{current=false;clearTimeout(timer);};
  },[view?.active,transport]);
  async function act(operation:'inspect'|'start'|'cancel'|'launch'|'focus'|'later',ids?:MacSetupToolId[]){
    if(lock.current||!view)return;lock.current=true;setBusy(true);setMessage('');
    try{
      const requestId=operation==='cancel'?view.requestId:operation==='later'?undefined:crypto.randomUUID();
      await read({operation,expectedRevision:view.revision,...(requestId?{requestId}:{}),...(ids?{selected:ids}:{})});
      if(operation==='start')setShowReceipt(true);
      if(operation==='inspect')setShowReceipt(false);
      return true;
    }
    catch(e){setMessage(e instanceof Error?e.message:'결과 확인이 필요합니다. 다시 시작 전에 같은 요청 결과를 읽어 주세요.');await read({operation:'status'}).catch(()=>{});return false;}
    finally{lock.current=false;if(alive.current)setBusy(false);}
  }
  const currentInventory=showInventory&&!view?.active&&inventory?.revision===view?.revision?inventory:null;
  function displayedRow(id:MacSetupToolId){
    return currentInventory?.rows.find(row=>row.id===id)??view?.rows.find(row=>row.id===id);
  }
  function statusRow(id:MacSetupToolId){
    const row=displayedRow(id);
    if(detecting&&showInventory&&!view?.active&&(!row||row.state==='unknown'))return {state:'checking' as const,message:'이 Mac에서 확인 중…'};
    return row??{state:'unknown' as const,message:'아직 확인하지 않았습니다.'};
  }
  const toolName=(id:MacSetupToolId)=>focusedName&&id===focusedTool?focusedName:MAC_SETUP_TOOLS.find(t=>t.id===id)!.label;
  const detailsTools=compact ? MAC_SETUP_TOOLS.filter(tool=>!COMPACT_TOOLS.some(choice=>choice.id===tool.id)) : MAC_SETUP_TOOLS;
  const planned=macSetupPrerequisites(selected);
  const progress=view?.progress;
  const requestTools=progress?.tools??planned;
  const displayedTools=!focusedTool&&(view?.active||showReceipt)?requestTools:planned;
  const settled=displayedTools.length>0&&displayedTools.every(id=>statusRow(id).state===(id.endsWith('-app')?'running':'installed'));
  const turnRow=view?.active?view.rows.find(r=>r.turn):undefined,turn=turnRow?.turn;
  const runningIds=view?.active?view.rows.filter(row=>requestTools.includes(row.id)&&macSetupPending(row.state)).map(row=>row.id):[];
  const finishedCount=progress?requestTools.length-progress.pending.length:requestTools.filter(id=>{
    const row=view?.rows.find(item=>item.id===id);
    return row&&row.state!=='unknown'&&!macSetupPending(row.state);
  }).length;
  const plan=!view?.active&&!detecting?macSetupPlanSummary(planned,id=>statusRow(id).state):null;
  const prepared=useRef(false);
  useEffect(()=>{if(settled&&!view?.active&&!prepared.current){prepared.current=true;onPrepared?.();}else if(!settled)prepared.current=false;},[settled,view?.active,onPrepared]);
  return <section aria-label="Mac 준비" data-testid="mac-setup-panel" className="space-y-4 rounded-2xl border border-[var(--accent-line)] bg-[var(--accent-soft)] p-5">
    {/* With `focusedName` the caller has just named the program and said what the button does. Repeating it here pushed the button off screen. */}
    {!focusedName&&<h3 className="text-base font-bold">{focusedTool?toolName(focusedTool)+' 프로그램 준비':compact?'이 Mac의 프로그램 준비':'1. 이 Mac의 프로그램 준비'}</h3>}
    {view?.active&&<div role="status" aria-live="polite" data-testid="mac-setup-turn" className="rounded-xl border-2 border-[var(--accent)] bg-[var(--bg)] p-4">
      {turn?<>
        <p className="text-xs font-semibold"><span className="rounded-full bg-[var(--accent)] px-2 py-0.5 text-[var(--on-accent)]">{turn.where}</span> 지금 할 일 · {toolName(turnRow!.id)}</p>
        <p className="mt-2 text-base font-bold leading-7">{turn.later?turn.what:'macOS 암호 창이 열리면 이 Mac의 로그인 암호를 입력하세요. 이미 확인했다면 설치가 끝날 때까지 기다려 주세요.'}</p>
        <p className="mt-1 text-sm leading-6">{turn.detail}</p>
        {turn.later&&<button type="button" className={button+' mt-3'} disabled={busy} onClick={()=>void act('later',[turnRow!.id])}>나중에 하기</button>}
      </>:<>
        <p className="text-base font-bold leading-7">프로그램을 확인하고 있어요.</p>
        <p className="mt-1 text-sm leading-6">{requestTools.length}개 중 {finishedCount}개 끝남{runningIds.length?' · 지금 '+runningIds.map(toolName).join(', '):''}. 할 일이 생기면 여기에 한 문장으로 알려 드려요. 이 창을 닫아도 준비는 계속돼요.</p>
      </>}
      {signupLinks.length>0&&<div className="mt-3"><p className="text-xs leading-5">기다리는 동안 다음 단계에 쓸 계정을 미리 만들어 두면 빨라요. 이미 있으면 넘어가세요.</p><div className="mt-2 flex flex-wrap gap-2">{signupLinks.map(link=><a key={link.url} href={link.url} target="_blank" rel="noreferrer" className={button+' inline-flex items-center'}>{link.label}</a>)}</div></div>}
    </div>}
    {plan&&plan.ai>0&&<p data-testid="mac-setup-plan" className="text-sm leading-6"><strong>버튼을 누르면:</strong> 선택한 항목에 필요한 프로그램 {plan.ai}개를 준비해요 · 직접 할 일: {plan.person.length?plan.person.join(', '):'없음'}. 할 일이 생기면 이 칸 맨 위에 한 문장으로 알려 드려요.</p>}
    {!compact&&!focusedName&&<p className="text-sm leading-6">{focusedTool?'아래 버튼으로 이 연결에 필요한 프로그램과 기반 도구만 준비합니다. 이미 설치된 항목은 재사용합니다.':'AI 앱이 없어도 여기서 시작할 수 있습니다. 필요한 항목을 선택하면 누락된 것만 차례로 설치하고 실제 실행을 확인합니다. 이미 설치된 프로그램과 계정은 보존합니다.'}</p>}
    {!compact&&!focusedTool&&<p className="text-xs leading-5">선택한 CLI에 필요한 Node.js·npm 또는 Git도 함께 확인합니다. macOS 설치·첫 실행 승인창은 직접 확인해 주세요. Node.js는 공식 설치 화면에서 npm과 함께 준비하며, Git은 Apple 개발자 도구로 준비합니다. 설치 중 창을 닫아도 같은 기록으로 이어갑니다.</p>}
    {compact&&!focusedTool&&<fieldset disabled={busy||view?.active} className="flex flex-wrap gap-x-4">
      <legend className="text-sm font-semibold">이 Mac에서 할 일</legend>
      <p className="basis-full text-xs leading-5">「AI 도구 한 번에 준비」를 누르면 Codex, Claude Code, Antigravity, Hermes와 필요한 Node.js·npm, Git을 한 번에 준비합니다.</p>
      {COMPACT_TOOLS.map(tool=><label key={tool.id} className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={selected.includes(tool.id)} onChange={event=>select(tool.id,event.target.checked)}/>{tool.label}</label>)}
    </fieldset>}
    <div className="flex flex-wrap gap-2">
      {compact&&!focusedTool&&<button className={button} disabled={!view||busy||view.active}
        onClick={()=>{const tools=[...AI_TOOLS];selectTools(tools);void act('start',tools);}}>
        AI 도구 한 번에 준비
      </button>}
      <button className={button+' bg-[var(--accent)] text-[var(--on-accent)]'} disabled={!view||busy||view.active||!selected.length} onClick={()=>void act('start',selected)}>{primaryLabel??'선택한 프로그램 준비 · 이어하기'}</button>
      <button className={button} disabled={!view||busy||view.active} onClick={()=>void act('inspect',focusedTool?[focusedTool]:undefined)}>설치·실행 다시 검사</button>
      {view?.active&&<button className={button} disabled={busy} onClick={()=>void act('cancel')}>중지 요청</button>}
      {view?.requestId&&<button className={button} disabled={busy} onClick={()=>{setShowInventory(false);setShowReceipt(true);void read({operation:'status'}).catch(e=>setMessage(e.message));}}>같은 요청 결과 보기</button>}
    </div>
    {(compact||focusedTool)&&<ol aria-label="프로그램 준비 진행상황" className="space-y-2 text-sm">{MAC_SETUP_TOOLS.filter(t=>displayedTools.includes(t.id)).map(t=>{
      const row=statusRow(t.id);
      const waiting=view?.active&&progress?.pending.includes(t.id)&&!macSetupPending(row.state);
      return <li key={t.id} aria-current={macSetupPending(row.state)?'step':undefined}><strong>{toolName(t.id)}</strong> · {waiting?'대기 중':statusLabel(t.id,row.state)}<span className="block text-xs text-[var(--ink-2)]">{waiting?'준비 순서를 기다리고 있어요.':row.message}</span></li>;
    })}</ol>}
    {!focusedTool&&<details open={compact?undefined:true}><summary className="cursor-pointer text-sm">준비할 프로그램 선택·상세 상태</summary>
    {[...new Set(detailsTools.map(t=>t.group))].map(group=><fieldset key={group} disabled={busy||view?.active} className="rounded-xl border border-[var(--line)] p-3"><legend className="px-2 text-xs font-semibold">{group}</legend><div className="space-y-2">{detailsTools.filter(t=>t.group===group).map(t=>{const row=statusRow(t.id);return <label key={t.id} className="flex items-start gap-3 text-sm"><input type="checkbox" className="mt-1" checked={selected.includes(t.id)} onChange={e=>select(t.id,e.target.checked)}/><span className="min-w-0 flex-1"><strong>{t.label}</strong><span className="ml-2 text-xs">{statusLabel(t.id,row.state)}</span><span className="block break-words text-xs leading-5 text-[var(--ink-2)]">{row.message}</span>{(row.state==='failed'||row.state==='needs-action')&&<a href={t.url} target="_blank" rel="noreferrer" className="inline-block py-2 text-xs underline">공식 안내</a>}</span></label>;})}</div></fieldset>)}</details>}
    <p role="status" className="text-sm leading-6">{busy?'같은 요청 결과를 확인하고 있습니다.':view?.active?'진행 중입니다. OS 확인창을 기다리는 동안에도 같은 요청 결과를 확인할 수 있습니다.':detecting&&showInventory?'이 Mac에 이미 설치된 프로그램을 확인하고 있습니다.':settled?'프로그램 실행을 확인했습니다.':'설치와 로그인은 별도입니다. 확인이 끝난 항목부터 사용할 수 있습니다.'} {message}</p>
    {view&&(['codex-app','claude-app'] as const).filter(id=>view.rows.some(r=>r.id===id&&r.state==='running')).map(id=><button key={id} className={button} disabled={busy} onClick={()=>{const prompt=macSetupHandoff(view);setHandoff(prompt);void writeOnboardingClipboard(prompt).then(async copied=>{if(await act('focus',[id]))setMessage(copied?'이어갈 안내를 복사했습니다. 열린 AI 앱에 붙여넣으세요.':'아래 안내를 직접 복사해 열린 AI 앱에 붙여넣으세요.');});}}>{id==='codex-app'?'Codex':'Claude'} 앱에서 이어가기 · 안내 복사</button>)}
    {handoff&&<textarea aria-label="Mac 준비 AI 인계문" readOnly value={handoff} onFocus={e=>e.currentTarget.select()} className="min-h-32 w-full rounded-xl border border-[var(--line)] bg-[var(--bg-input)] p-3 text-xs"/>}
    {!compact&&!focusedTool&&<p className="text-xs leading-5">2. 아래 ‘프로젝트 작업용 서비스 계정’에서 사용할 이메일을 하나씩 연결하세요. 비밀번호·2FA·키체인 승인은 공식 화면에서 직접 처리하며, JSON·토큰·키는 AI 채팅으로 보내지 않습니다.</p>}
  </section>;
}
