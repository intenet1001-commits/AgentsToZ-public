import {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {MailAccountsPanel,useMailSetupBrowser} from './MailAccountsPanel';
import './HelpdeskPanel.css';
import {invoke} from '@tauri-apps/api/core';
import {terminalLocalRequest} from './aiTerminalClient';
import {MAX_GEMINI_API_KEY_LENGTH} from './geminiVoiceSettings';
import {GITHUB_BROWSER_HOME, TOOL_SETUP_PATH, type ToolSetupReceipt} from './helpdeskToolSetup';
import {openPreferredBrowser} from './openPreferredBrowser';

type ToolSetupTransport = (input: Record<string, unknown>) => Promise<{setup: ToolSetupReceipt | null}>;
export const toolSetupTransport: ToolSetupTransport = input => terminalLocalRequest(TOOL_SETUP_PATH, input);
const closeWindow = () => invoke<void>('close_helpdesk_tool_setup');
export const showHelpdeskToolSetupWindow = () => invoke<void>('open_helpdesk_tool_setup');

export async function openHelpdeskGitHubBrowser(requestId: string, transport = toolSetupTransport) {
  const {setup} = await transport({operation:'github-claim',requestId});
  if (setup?.state !== 'opening') return;
  let opened = false;
  try {
    await openPreferredBrowser(GITHUB_BROWSER_HOME, null, true);
    opened = true;
  } finally {
    await transport({operation:opened?'github-opened':'github-unconfirmed',requestId});
  }
}

export function useHelpdeskToolSetupPresenter(enabled:boolean,transport=toolSetupTransport,present:(setup:ToolSetupReceipt)=>void|Promise<void>=showHelpdeskToolSetupWindow){
  useEffect(()=>{
    if(!enabled)return;
    let mounted=true,lastShown:string|undefined,timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{
      try{
        const {setup}=await transport({operation:'pending'});
        if(mounted&&setup?.state==='pending'&&lastShown!==setup.requestId){
          await present(setup);
          lastShown=setup.requestId;
        }
      }catch{/* The local sidecar may still be starting. */}
      finally{if(mounted)timer=setTimeout(()=>void poll(),1500);}
    };
    void poll();
    return()=>{mounted=false;clearTimeout(timer);};
  },[enabled,transport,present]);
}


export function HelpdeskToolSetupWindow({transport = toolSetupTransport, onClose = closeWindow}: {
  transport?: ToolSetupTransport;
  onClose?: () => void | Promise<void>;
}) {
  const key = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const [setup, setSetup] = useState<ToolSetupReceipt | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let active = true;
    void transport({operation: 'prompt'}).then(result => {
      if (!active) return;
      setSetup(result.setup);
      if (!result.setup) setMessage('대기 중인 입력 요청이 없습니다.');
    }).catch(() => { if (active) setMessage('입력 요청을 확인하지 못했습니다.'); });
    return () => { active = false; };
  }, [transport]);

  async function save() {
    const input = key.current;
    if (!setup || !input || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setMessage('');
    try {
      const result = await transport({operation: 'save', requestId: setup.requestId, apiKey: input.value.trim()});
      if (result.setup?.state !== 'saved') throw Error();
      input.value = '';
      setSetup(result.setup);
    } catch {
      setMessage('API 키 형식이나 저장 상태를 확인한 뒤 다시 시도하세요.');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  async function dismiss() {
    if (submitting.current) return;
    if (key.current) key.current.value = '';
    if (setup?.state === 'pending') {
      try { await transport({operation: 'dismiss', requestId: setup.requestId}); }
      catch { setMessage('입력 요청을 닫지 못했습니다. 다시 시도하세요.'); return; }
    }
    await onClose();
  }

  return <main aria-labelledby="tool-setup-title" className="min-h-screen bg-[var(--bg)] p-6 text-[var(--text)]">
    <h1 id="tool-setup-title" className="text-lg font-semibold">Gemini Live API 키 입력</h1>
    {setup&&<p className="my-2 text-sm">요청 위치: {setup?.source === 'mcp' ? '연결된 외부 에이전트' : '아젠투지 헬프데스크'}</p>}
    <p className="my-2 text-sm">이 기기의 아젠투지 음성 기능에 사용합니다. 키는 키체인으로 보호해 저장합니다.</p>
    {setup?.state === 'saved' && <p role="status" className="my-3">API 키 저장 완료. 음성 설정에서 Live 연결을 검사할 수 있습니다.</p>}
    {message && <p role="alert" className="my-3">{message}</p>}
    {setup?.state === 'pending' && <form className="my-4 space-y-3" onSubmit={event => {event.preventDefault(); void save();}}>
      <label className="block text-sm">Gemini API 키
        <input ref={key} type="password" required minLength={20} maxLength={MAX_GEMINI_API_KEY_LENGTH}
          autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={busy}
          className="mt-1 block min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--bg-input)] px-3" />
      </label>
      <button type="submit" className="helpdesk-button helpdesk-primary min-h-11 rounded-lg border border-[var(--line)] px-3" disabled={busy}>{busy ? '저장 중…' : '키 저장'}</button>
    </form>}
    <button type="button" className="min-h-11 rounded-lg border border-[var(--line)] px-3" disabled={busy} onClick={() => void dismiss()}>{setup?.state === 'pending' ? '취소' : '닫기'}</button>
  </main>;
}


export function HelpdeskMailboxSetup({setup, onClose, transport=toolSetupTransport}:{
  setup: ToolSetupReceipt;
  onClose:()=>void;
  transport?: ToolSetupTransport;
}){
  const dialog=useRef<HTMLDialogElement>(null);
  const mailBrowser=useMailSetupBrowser(dialog);
  const [receipt,setReceipt]=useState(setup);
  const [notice,setNotice]=useState('');
  const [closing,setClosing]=useState(false);

  useEffect(()=>{dialog.current?.showModal();},[]);
  useEffect(()=>{
    if(receipt.state!=='pending')return;
    let alive=true,timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{
      try{
        const {setup:latest}=await transport({operation:'mail-status',requestId:setup.requestId});
        if(alive&&latest&&latest.state!=='pending')setReceipt(latest);
      }catch{/* A transient sidecar failure is retried while the panel is open. */}
      finally{if(alive)timer=setTimeout(()=>void poll(),2000);}
    };
    void poll();
    return ()=>{alive=false;clearTimeout(timer);};
  },[receipt.state,setup.requestId,transport]);

  async function connected(connectedCount:number){
    const {setup:latest}=await transport({operation:'mail-connected',requestId:setup.requestId,connectedCount});
    if(latest)setReceipt(latest);
    if(latest?.state!=='connected')throw Error('메일함 등록 요청을 마치지 못했습니다.');
  }

  async function close(){
    if(closing)return;
    setClosing(true);setNotice('');
    try{
      if(receipt.state==='pending')await transport({operation:'mail-cancel',requestId:setup.requestId});
      onClose();
    }catch{setNotice('등록 요청을 닫지 못했습니다. 다시 눌러 주세요.');setClosing(false);}
  }

  return <>{mailBrowser.resumeButton}{createPortal(<dialog ref={dialog} className="helpdesk-shell" aria-labelledby="helpdesk-mailbox-heading"
    onCancel={event=>{event.preventDefault();void close();}}>
      <header className="helpdesk-header"><h2 id="helpdesk-mailbox-heading">메일함 등록 도움받기</h2></header>
      <section className="helpdesk-task">
        {receipt.state==='pending'&&<MailAccountsPanel guided onOpenSetup={mailBrowser.open} onBatchConnected={connected}/>}
        {receipt.state==='connected'&&<p role="status">메일함 {receipt.connectedCount}개의 서버 연결을 확인했습니다.</p>}
        {receipt.state==='expired'&&<p role="status">등록 요청 시간이 지났습니다. 새 요청으로 이어서 진행할 수 있습니다.</p>}
        {receipt.state==='cancelled'&&<p role="status">등록 요청이 취소됐습니다. 등록한 메일함은 메일함 관리에서 확인할 수 있습니다.</p>}
        {notice&&<p role="alert">{notice}</p>}
        <button type="button" className="helpdesk-button" disabled={closing} onClick={()=>void close()}>{receipt.state==='pending'?'등록 요청 취소':'닫기'}</button>
      </section>
  </dialog>,document.body)}</>;
}
