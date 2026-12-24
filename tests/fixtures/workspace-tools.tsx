import React from 'react';
import {createRoot} from 'react-dom/client';
import {WorkspaceTools} from '../../src/components/WorkspaceTools';
import {WorkspaceToolGroup} from '../../src/components/WorkspaceToolGroup';
import {WorkspaceScreenEntries} from '../../src/WorkspaceScreenEntries';
import '../../src/appearanceTokens.css';
import '../../src/workspaceDesign.css';

const fixture=window as typeof window&{isTauri:boolean;nativeCalls:string[];toolActions:string[];failStatus:boolean;blocked:boolean;supported:boolean;running:boolean;updatePending:boolean;legacyDevices:number;failOpen:boolean;unverifiedOpen:boolean;viewing:boolean;failRestart:boolean;tickHelpers:()=>void;helperTimerCount:()=>number;__TAURI_INTERNALS__:unknown};
fixture.isTauri=true;fixture.nativeCalls=[];fixture.toolActions=[];fixture.failStatus=new URLSearchParams(location.search).has('status-fail');fixture.blocked=false;fixture.supported=true;fixture.running=false;fixture.updatePending=false;fixture.legacyDevices=0;fixture.failOpen=false;fixture.unverifiedOpen=false;fixture.viewing=false;fixture.failRestart=false;
let nextTimer=1000;const timers=new Map<number,TimerHandler>();
const realSet=window.setInterval.bind(window),realClear=window.clearInterval.bind(window);
window.setInterval=((handler:TimerHandler,delay?:number,...args:unknown[])=>{
  if(delay!==5000)return realSet(handler,delay,...args);
  const id=nextTimer++;timers.set(id,handler);return id;
}) as typeof window.setInterval;
window.clearInterval=((id?:number)=>{if(id!==undefined&&timers.delete(id))return;realClear(id);}) as typeof window.clearInterval;
fixture.tickHelpers=()=>{for(const handler of timers.values())if(typeof handler==='function')handler();};
fixture.helperTimerCount=()=>timers.size;
fixture.__TAURI_INTERNALS__={invoke:async(command:string)=>{
  fixture.nativeCalls.push(command);
  if(command==='get_screen_helper'||command==='get_viewer_helper'){
    if(fixture.failStatus)throw Error('fixture status unavailable');
    return {supported:fixture.supported,installed:true,bundled:true,running:fixture.running,updatePending:fixture.updatePending,otherInstanceRunning:fixture.blocked,instanceStatusUnknown:false,state:fixture.running?{power:'on',viewing:fixture.viewing,devices:fixture.legacyDevices,capture:true,control:true,loginItem:'off'}:null};
  }
  if(command==='open_screen_helper'||command==='open_viewer_helper'){if(fixture.failOpen)throw Error('fixture helper open failed');return {verified:!fixture.unverifiedOpen};}
  // screen_helper.rs restart: stops the quiet old copy, installs the waiting one and opens it.
  if(command==='restart_screen_helper'){if(fixture.failRestart)throw Error('fixture restart refused');fixture.updatePending=false;return {verified:true};}
  throw Error('Unexpected native operation in tools fixture');
}};
const action=(id:string,label:string)=><button type="button" data-testid={id} onClick={()=>fixture.toolActions.push(id)}>{label}</button>;
createRoot(document.getElementById('root')!).render(<div className="workspace-sidebar-footer" style={{position:'absolute',bottom:0,left:0,width:264}}>
  <WorkspaceTools label="도구 및 설정">
    <div className="workspace-tools-quick">{action('setup','내 기기와 연결')}{action('usage','AI 사용량')}{action('guide','가이드')}{action('helpdesk','아젠투지 헬프데스크')}</div>
    <div className="workspace-project-tools">
      <WorkspaceToolGroup id="devices" title="화면 공유·원격 접속" description="Mac 연결, QR 원격제어, 원격 작업 권한" whenOpen={<WorkspaceScreenEntries lang="ko"/>}>
        {action('computer-use','컴퓨터 유즈')}{action('teams','Teams 원격 작업 허용 프로젝트')}
      </WorkspaceToolGroup>
      {/* Mirrors App's 「AI 대화·도구」 (PLAN 2026-11-28 §4-6): two captioned doors, their settings, then the work aids. */}
      <WorkspaceToolGroup id="collaboration" title="AI 대화·도구" description="아젠투지 호출·대화, 커뮤니티, AI 작업 보조" attention={{count: 1, title: '커뮤니티 승인 요청 1건'}}>
        <button type="button" data-testid="call" data-tool-tier="primary" aria-label="아젠투지 호출" aria-describedby="fixture-call-caption" onClick={()=>fixture.toolActions.push('call')}>
          <span className="workspace-tool-primary__name">아젠투지 호출</span><small id="fixture-call-caption" className="workspace-tool-primary__caption">말하거나 적어서 맡기기</small></button>
        <button type="button" data-testid="rooms" data-tool-tier="primary" aria-label="아젠투지 대화" aria-describedby="fixture-rooms-caption" onClick={()=>fixture.toolActions.push('rooms')}>
          <span className="workspace-tool-primary__name">아젠투지 대화</span><small id="fixture-rooms-caption" className="workspace-tool-primary__caption">다른 기기 2대 · 맡긴 작업과 답</small></button>
        {action('voice','호출 설정')}
        <button type="button" data-testid="chat" onClick={()=>fixture.toolActions.push('chat')}>커뮤니티 입장·승인<span className="workspace-tools-attention" aria-label="승인 요청 1건">1</span></button>
        {action('settings','아젠투지 설정')}
        <p className="workspace-tools-subhead">AI 작업 보조</p>
        {action('effort','앱 에포트 자동 조절')}
      </WorkspaceToolGroup>
      <WorkspaceToolGroup id="data" title="프로젝트 데이터" description="내보내기와 동기화">{action('data-export','내보내기')}</WorkspaceToolGroup>
      <WorkspaceToolGroup id="support" title="문제 해결·고급 도구" description="잠금 복구와 로그 복사" attention={{count: 2, title: '복구할 잠금 2개'}}>
        {action('pinned-project','AgentsToZ_byCS')}
        <details className="workspace-tools-advanced"><summary>OPS 운영 폴더</summary><div className="workspace-tools-advanced__body">{action('ops','AgentsToZ OPS 운영 폴더 열기')}</div></details>
      </WorkspaceToolGroup>
    </div>
  </WorkspaceTools>
</div>);
