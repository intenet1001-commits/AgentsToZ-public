import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {RemoteExternalAgentFeed} from '../../src/RemoteExternalAgentFeed';
import '../../src/remote-control-portal.css';

const pending:any[]=[];
function Fixture(){
  const [opened,setOpened]=useState(0),[online,setOnline]=useState(true),[ready,setReady]=useState(false);
  const [viewer,setViewer]=useState("");
  Object.assign(window,{externalFeedFixture:{pending,setOnline,setReady}});
  return <div className="remote-panel"><output data-testid="opened">{opened}</output><output data-testid="viewer">{viewer}</output>
    <RemoteExternalAgentFeed hostName="Mac A" online={online} ready={ready} projects={[{controlId:'project-a',name:'프로젝트 A'},{controlId:'project-b',name:'프로젝트 B'}]}
      transport={request=>new Promise((resolve,reject)=>pending.push({request,resolve,reject}))} onOpenScreen={()=>setOpened(n=>n+1)}
      onOpenViewer={location.search.includes("viewer=1")?setViewer:undefined}/></div>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
