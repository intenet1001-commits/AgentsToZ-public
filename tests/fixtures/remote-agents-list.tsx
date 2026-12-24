import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {RemoteAgentsList} from '../../src/RemoteAgentsList';
import {RemoteControlRelayRequestError,REMOTE_CONTROL_FEATURES_UNKNOWN} from '../../src/remoteControlRelayController';
import type {RemoteFeatureAvailability} from '../../src/remoteFeatureAvailability';
import '../../src/remote-control-portal.css';

const pending:any[]=[];
function Fixture(){
  const [opened,setOpened]=useState(0),[online,setOnline]=useState(true),[ready,setReady]=useState(false);
  const [support,setSupport]=useState<RemoteFeatureAvailability>('ready');
  const [viewer,setViewer]=useState(''),[workroom,setWorkroom]=useState('');
  Object.assign(window,{agentsFixture:{pending,setOnline,setReady,setSupport,
    // What the relay controller throws for a workspace request while a renewed session's features are still unknown.
    unknown:()=>new RemoteControlRelayRequestError(REMOTE_CONTROL_FEATURES_UNKNOWN,'연결한 Mac의 기능을 확인하고 있습니다. 잠시 뒤 다시 시도하세요.')}});
  return <div className="remote-panel" style={{padding:'0 16px'}}><output data-testid="opened">{opened}</output><output data-testid="viewer">{viewer}</output><output data-testid="workroom">{workroom}</output>
    <RemoteAgentsList host="host-a" hostName="Mac A" online={online} ready={ready} support={support} projects={[{controlId:'project-a-0001',name:'프로젝트 A'},{controlId:'project-b-0001',name:'프로젝트 B'}]}
      transport={request=>new Promise((resolve,reject)=>pending.push({request,resolve,reject}))} onOpenScreen={()=>setOpened(n=>n+1)}
      onOpenViewer={location.search.includes('viewer=1')?setViewer:undefined} onOpenWorkroom={entry=>setWorkroom(JSON.stringify(entry))}
      fallback={<p data-testid="older-feeds">이전 목록</p>}/></div>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
