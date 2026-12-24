import {useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {isTauri} from './lib/env';
import {openAgentstozRoomsWindow} from './agentstozRoomsWindow';
import './HelpdeskPanel.css';

type TailscaleStatus = {
  state:'connected'|'disconnected'|'not-installed'|'unavailable'|'unsupported';
  onlinePeers?:number;
};

export type TailscaleStatusCheck = () => Promise<TailscaleStatus>;

const checkNativeStatus:TailscaleStatusCheck = () => isTauri()
  ? invoke<TailscaleStatus>('tailscale_connection_status')
  : Promise.resolve({state:'unsupported'});

function statusCopy(status:TailscaleStatus):string {
  switch(status.state){
    case 'connected': {
      const count=status.onlinePeers;
      return typeof count==='number'&&Number.isSafeInteger(count)&&count>=0
        ? `이 기기의 Tailscale 연결 확인 · 다른 온라인 기기 ${count}대`
        : '이 기기의 Tailscale 연결을 확인했습니다.';
    }
    case 'disconnected': return '이 기기는 Tailscale에 연결되어 있지 않습니다. Tailscale 앱에서 로그인하거나 연결을 켠 뒤 다시 확인하세요.';
    case 'not-installed': return '이 기기에서 Tailscale을 찾지 못했습니다. 공식 앱을 설치한 뒤 다시 확인하세요.';
    case 'unsupported': return '이 기기의 상태는 아젠투지 데스크톱 앱에서 확인할 수 있습니다.';
    default: return '이 기기의 연결 상태를 읽지 못했습니다. Tailscale 앱에서 상태를 확인한 뒤 다시 시도하세요.';
  }
}

export function HelpdeskTailscaleSetup({onBack,backLabel='질문으로 돌아가기',checkStatus=checkNativeStatus}:{onBack?:()=>void;backLabel?:string;checkStatus?:TailscaleStatusCheck}){
  const [status,setStatus]=useState<TailscaleStatus|null>(null);
  const [checking,setChecking]=useState(false);
  const [roomsError,setRoomsError]=useState('');

  async function check(){
    setChecking(true);
    try{setStatus(await checkStatus());}
    catch{setStatus({state:'unavailable'});}
    finally{setChecking(false);}
  }

  async function openRooms(){
    setRoomsError('');
    try{await openAgentstozRoomsWindow('all');}
    catch(error){setRoomsError(`「아젠투지 대화」 창을 열지 못했습니다. ${error instanceof Error?error.message:String(error)}`);}
  }

  return <section className={onBack?'helpdesk-task':'space-y-3'} aria-label="여러 기기 연결 · Tailscale">
    <div className="helpdesk-bubble">
      <h3>여러 기기 연결 · Tailscale</h3>
      <p>서로 다른 네트워크에서 Mac과 Windows로 아젠투지 대화나 워크룸을 쓸 때, 기기 간 사설 네트워크를 준비하는 선택 단계예요.</p>
      <ol className="helpdesk-checklist">
        <li>연결할 각 기기에 공식 Tailscale 앱을 설치하세요.</li>
        <li>Tailscale 앱에서 로그인을 시작하고 같은 사설 네트워크에 기기를 연결하세요. 계정 정보는 Tailscale의 공식 로그인 화면에서만 입력하세요.</li>
        <li>아래 버튼으로 이 기기의 연결을 확인하세요. 관리 권한이 있다면 Tailscale 기기 목록에서 다른 기기도 확인할 수 있어요.</li>
      </ol>
      <div className="helpdesk-actions">
        <a className="helpdesk-button inline-flex items-center justify-center" href="https://tailscale.com/download" target="_blank" rel="noopener noreferrer">Tailscale 공식 다운로드</a>
        <a className="helpdesk-button inline-flex items-center justify-center" href="https://console.tailscale.com/admin/machines" target="_blank" rel="noopener noreferrer">Tailscale 기기 목록</a>
      </div>
    </div>
    <div className="helpdesk-bubble">
      <h4>아젠투지 대화와 업무 확인</h4>
      <p>지금 아젠투지 대화는 앱의 커뮤니티 연결을 사용해요. 업무를 받으려면 대상 기기에서 아젠투지가 실행 중이고 업무 수신이 가능해야 해요.</p>
      <p>아젠투지 대화 화면에서 대화 참가와 기기별 업무 접수를 확인하세요. 앱을 다시 연 뒤에는 같은 업무의 접수와 결과를 확인하세요.</p>
      <button type="button" className="helpdesk-button" onClick={()=>void openRooms()}>아젠투지 대화 · 전체방 열기</button>
      {roomsError&&<p role="alert">{roomsError}</p>}
    </div>
    <div className="helpdesk-actions">
      <button type="button" className="helpdesk-button helpdesk-primary disabled:opacity-50" disabled={checking} onClick={()=>void check()}>이 기기 연결 확인</button>
      {onBack&&<button type="button" className="helpdesk-button" onClick={onBack}>{backLabel}</button>}
    </div>
    <p role="status">{checking?'이 기기의 Tailscale 상태를 확인하는 중…':status?statusCopy(status):''}</p>
  </section>;
}
