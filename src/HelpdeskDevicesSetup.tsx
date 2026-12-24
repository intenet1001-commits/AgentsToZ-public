import {useCallback,useEffect,useRef,useState} from 'react';
import {terminalLocalRequest} from './aiTerminalClient';
import {HELPDESK_PATH,type HelpdeskAction} from './helpdeskKnowledge';
import {openPreferredBrowser} from './openPreferredBrowser';
import {announcementErrorText,readCommunityAnnouncements,sendCommunityAnnouncement} from './CommunityAnnouncements';
import {announcementRefusal,type AnnouncementInbox,type AnnouncementReceipt} from './communityAnnouncementContract';
import {
  HELPDESK_DEVICES_STATUS,TAILSCALE_LINKS,devicesTestStep,devicesTestText,normalizeTailscaleView,readDevicesChoice,readDevicesTest,
  tailscaleNetworkStep,tailscaleOsLabel,tailscalePeerStep,writeDevicesChoice,writeDevicesTest,
  type DevicesChoice,type DevicesStepTone,type DevicesTestSend,type TailscaleView,
} from './helpdeskDevices';

export interface HelpdeskDevicesTransport{
  status:()=>Promise<TailscaleView>;
  inbox:()=>Promise<AnnouncementInbox>;
  send:(requestId:string,text:string)=>Promise<AnnouncementReceipt>;
}
const native:HelpdeskDevicesTransport={
  status:async()=>normalizeTailscaleView((await terminalLocalRequest(HELPDESK_PATH,{operation:HELPDESK_DEVICES_STATUS})).devices),
  inbox:()=>readCommunityAnnouncements(false),
  send:sendCommunityAnnouncement,
};
const store=()=>{try{return window.localStorage;}catch{return null;}};
const toneLabel:Record<DevicesStepTone,string>={done:'완료',todo:'할 일',wait:'확인 중'};
const MAC_STEPS=[
  '공식 다운로드 화면에서 Mac용 Tailscale을 받아 설치합니다(Mac App Store 또는 공식 설치 파일).',
  'Tailscale을 열고, VPN 구성을 추가할지 묻는 Mac 승인 창이 나오면 직접 확인합니다.',
  '「Log in」을 눌러 다른 기기와 같은 계정으로 로그인합니다. 처음 가입하는 경우에만 가입 화면에서 계정을 고릅니다.',
  '메뉴 막대의 Tailscale이 연결됨으로 바뀌면 이 화면에서 「연결 다시 확인」을 누릅니다.',
] as const;
const WINDOWS_STEPS=[
  '공식 다운로드 화면에서 Windows용 설치 파일을 받아 실행합니다. 관리자 승인 창은 직접 확인합니다.',
  '작업 표시줄 알림 영역의 Tailscale 아이콘에서 「Log in」을 누릅니다.',
  '이 Mac과 같은 계정으로 로그인합니다. 새로 가입하지 않습니다.',
  'Windows가 켜져 있고 Tailscale이 연결되면 이 Mac의 「2. 상대 기기 연결」에 Windows가 보입니다.',
] as const;

/**
 * 헬프데스크 「여러 기기」. Read-only about Tailscale: it never installs, signs in, signs up or approves a device.
 * The one write is a community test announcement the person sends, under a request ID kept until its answer is known.
 */
export function HelpdeskDevicesSetup({onAction,onBack,onOpenTailscale,transport=native}:{onAction:(action:HelpdeskAction)=>void;onBack:()=>void;onOpenTailscale:()=>void;transport?:HelpdeskDevicesTransport}){
  const [choice,setChoice]=useState<DevicesChoice|null>(()=>readDevicesChoice(store()));
  const [view,setView]=useState<TailscaleView|null>(null),[viewError,setViewError]=useState('');
  const [inbox,setInbox]=useState<AnnouncementInbox|null>(null),[inboxError,setInboxError]=useState('');
  const [test,setTest]=useState<DevicesTestSend|null>(()=>readDevicesTest(store()));
  const [signup,setSignup]=useState<'new'|'existing'|null>(null),[busy,setBusy]=useState(''),[sendError,setSendError]=useState(''),[linkError,setLinkError]=useState('');
  const generation=useRef(0),sending=useRef(false);
  const remember=(next:DevicesTestSend|null)=>{writeDevicesTest(store(),next);setTest(next);};
  const reread=useCallback(()=>transport.inbox().then(next=>{setInbox(next);setInboxError('');}),[transport]);
  const check=useCallback(async()=>{
    const ticket=++generation.current;setBusy('check');
    const [status,community]=await Promise.allSettled([transport.status(),transport.inbox()]);
    if(ticket!==generation.current)return;
    if(status.status==='fulfilled'){setView(status.value);setViewError('');}else setViewError('이 기기의 Tailscale 상태를 읽지 못했습니다. Tailscale 앱에서 직접 확인하세요.');
    if(community.status==='fulfilled'){setInbox(community.value);setInboxError('');}else setInboxError(announcementErrorText(community.reason,'커뮤니티 공지 상태를 읽지 못했습니다.'));
    setBusy('');
  },[transport]);
  useEffect(()=>{if(choice==='multi')void check();return()=>{generation.current++;};},[choice,check]);
  // While a sent test waits for a person's 「확인」 on the other device, read the receipts again now and then.
  const waiting=!!test?.seq&&inbox?.inside===true&&devicesTestStep(inbox,test).tone==='wait';
  useEffect(()=>{if(!waiting)return;const timer=setInterval(()=>{if(!document.hidden)void reread().catch(()=>{});},15_000);return()=>clearInterval(timer);},[waiting,reread]);
  const choose=(next:DevicesChoice)=>{writeDevicesChoice(store(),next);setChoice(next);};
  const open=(url:string)=>{setLinkError('');void openPreferredBrowser(url).catch(()=>setLinkError('공식 화면을 열지 못했습니다. 브라우저에서 직접 여세요: '+url));};
  const link=(url:string,label:string)=><a className="helpdesk-button" href={url} target="_blank" rel="noreferrer" onClick={e=>{e.preventDefault();open(url);}}>{label}</a>;
  async function send(fresh:boolean){
    if(sending.current)return;sending.current=true;setBusy('send');setSendError('');
    // A send whose answer is unknown goes again under the same ID and text; only a new test gets a new ID.
    const at=Date.now(),pending=!fresh&&test&&test.seq===null?test:{id:crypto.randomUUID(),text:devicesTestText(at),at,seq:null};
    remember(pending);
    let stored=false;
    try{
      const receipt=await transport.send(pending.id,pending.text);
      remember({...pending,seq:receipt.seq});stored=true;
    }catch(e){
      const message=e instanceof Error?e.message:String(e);
      if(announcementRefusal(message))remember(null);
      setSendError(announcementRefusal(message)??'시험 공지 결과를 확인하지 못했습니다. 「같은 요청으로 결과 확인」을 누르면 같은 요청의 결과를 다시 묻습니다.');
    }
    // The receipt is already kept; a failed re-read is only a stale list, not an unknown send.
    if(stored)try{await reread();}catch(e){setInboxError(announcementErrorText(e,'커뮤니티 공지 상태를 읽지 못했습니다.'));}
    sending.current=false;setBusy('');
  }
  const network=view?tailscaleNetworkStep(view):null,peer=view?tailscalePeerStep(view):null,message=devicesTestStep(inbox,test);
  const line=(tone:DevicesStepTone,text:string)=><p role="status"><strong>{toneLabel[tone]}</strong> · {text}</p>;
  return <section className="helpdesk-task" aria-label="여러 기기 연결 안내">
    <div className="helpdesk-bubble"><h3>여러 기기를 함께 쓰나요?</h3>
      <p>Mac·Windows를 여러 대 쓰면 Tailscale로 기기들을 한 사설 네트워크에 묶어 둘 수 있어요. 아젠투지 대화와 공지는 Tailscale 없이도 동작합니다. 앱은 Tailscale 상태를 읽기만 하고, 설치·로그인·기기 승인은 직접 공식 화면에서 진행합니다.</p>
      <div className="helpdesk-provider-choices" role="group" aria-label="사용하는 기기 수">
        <button type="button" className="helpdesk-button" aria-pressed={choice==='single'} onClick={()=>choose('single')}>한 기기만 써요</button>
        <button type="button" className="helpdesk-button" aria-pressed={choice==='multi'} onClick={()=>choose('multi')}>여러 기기를 써요</button>
      </div>
    </div>
    <button type="button" className="helpdesk-button" onClick={onOpenTailscale}>Tailscale 설치·상태 확인</button>
    {!choice&&<button type="button" className="helpdesk-button" onClick={onBack}>질문으로 돌아가기</button>}
    {choice==='single'&&<div className="helpdesk-bubble"><p>한 기기만 쓰면 이 단계는 필요 없어요. 나중에 기기를 더하면 여기서 「여러 기기를 써요」를 고르세요.</p><button type="button" className="helpdesk-button helpdesk-primary" onClick={onBack}>질문으로 돌아가기</button></div>}
    {choice==='multi'&&<>
      <section className="helpdesk-bubble" aria-label="1. 이 기기의 네트워크 연결"><h4>1. 이 기기의 네트워크 연결</h4>
        {network?line(network.tone,network.text):<p role="status">{busy==='check'?'확인 중…':viewError||'아직 확인하지 않았습니다.'}</p>}
        {view&&viewError&&<p role="alert">{viewError}</p>}
        {network?.offerSignup&&<>
          <div className="helpdesk-provider-choices" role="group" aria-label="Tailscale 가입 여부">
            <button type="button" className="helpdesk-button" aria-pressed={signup==='existing'} onClick={()=>setSignup('existing')}>이미 쓰는 네트워크가 있어요</button>
            <button type="button" className="helpdesk-button" aria-pressed={signup==='new'} onClick={()=>setSignup('new')}>처음 가입해요</button>
          </div>
          {signup==='existing'&&<p>다른 기기에서 쓰는 계정으로 로그인만 하세요. 새로 가입하면 따로 떨어진 네트워크가 생겨 기기끼리 보이지 않습니다.</p>}
          {signup==='new'&&<><p>공식 가입 화면에서 Google·Microsoft·GitHub·Apple 등 기존 계정으로 가입하면 내 네트워크가 만들어집니다. 가입은 한 번만 합니다 — 다른 기기는 같은 계정으로 로그인만 합니다.</p><div className="helpdesk-actions">{link(TAILSCALE_LINKS.signup,'Tailscale 공식 가입 화면 열기')}</div></>}
        </>}
        {network?.openMachines&&<div className="helpdesk-actions">{link(TAILSCALE_LINKS.machines,'Tailscale 관리 콘솔 · Machines 열기')}</div>}
        <div className="helpdesk-actions"><button type="button" className="helpdesk-button" disabled={busy!==''} onClick={()=>void check()}>연결 다시 확인</button></div>
      </section>
      <details className="helpdesk-bubble" aria-label="Mac·Windows에 설치하고 네트워크에 추가">
        <summary className="min-h-11 cursor-pointer font-semibold">Mac·Windows에 설치하고 네트워크에 추가하기</summary>
        <h4>Mac</h4><ol className="helpdesk-checklist">{MAC_STEPS.map(step=><li key={step}>{step}</li>)}</ol><div className="helpdesk-actions">{link(TAILSCALE_LINKS.mac,'Mac용 Tailscale 받기')}</div>
        <h4>Windows</h4><ol className="helpdesk-checklist">{WINDOWS_STEPS.map(step=><li key={step}>{step}</li>)}</ol><div className="helpdesk-actions">{link(TAILSCALE_LINKS.windows,'Windows용 Tailscale 받기')}</div>
      </details>
      <section className="helpdesk-bubble" aria-label="2. 상대 기기 연결"><h4>2. 상대 기기 연결</h4>
        {peer?line(peer.tone,peer.text):<p role="status">이 기기의 네트워크 연결을 먼저 확인합니다.</p>}
        {!!view?.mine.length&&<ul className="helpdesk-checklist" aria-label="같은 계정의 기기">{view.mine.map(item=><li key={item.name}>{item.name} · {tailscaleOsLabel(item.os)} · {item.online?'온라인':'꺼져 있음'}</li>)}</ul>}
      </section>
      <section className="helpdesk-bubble" aria-label="3. 아젠투지 시험 메시지"><h4>3. 아젠투지 시험 메시지 수신</h4>
        {line(message.tone,message.text)}
        {inboxError&&<p role="alert">{inboxError}</p>}
        {sendError&&<p role="alert">{sendError}</p>}
        {!!message.waiting.length&&message.tone==='done'&&<p>아직 확인하지 않은 기기: {message.waiting.join(', ')}</p>}
        <div className="helpdesk-actions">
          {inbox&&!inbox.inside&&<button type="button" className="helpdesk-button helpdesk-primary" onClick={()=>onAction('dialogue')}>커뮤니티 입장·승인 열기</button>}
          {inbox?.inside&&test?.seq===null&&<button type="button" className="helpdesk-button helpdesk-primary" disabled={busy!==''} onClick={()=>void send(false)}>같은 요청으로 결과 확인</button>}
          {inbox?.inside&&test?.seq===null&&<button type="button" className="helpdesk-button" disabled={busy!==''} onClick={()=>{remember(null);setSendError('');}}>다시 보내지 않고 닫기</button>}
          {inbox?.inside&&test?.seq!==null&&<button type="button" className={'helpdesk-button'+(test?'':' helpdesk-primary')} disabled={busy!==''} onClick={()=>void send(true)}>{test?'새 시험 공지 보내기':'상대 기기에 시험 공지 보내기'}</button>}
          {inbox?.inside&&!!test?.seq&&<button type="button" className="helpdesk-button" disabled={busy!==''} onClick={()=>void reread().catch(e=>setInboxError(announcementErrorText(e,'커뮤니티 공지 상태를 읽지 못했습니다.')))}>수신 확인 다시 보기</button>}
        </div>
      </section>
      {linkError&&<p role="alert">{linkError}</p>}
      <div className="helpdesk-actions"><button type="button" className="helpdesk-button" onClick={onBack}>질문으로 돌아가기</button></div>
    </>}
  </section>;
}
