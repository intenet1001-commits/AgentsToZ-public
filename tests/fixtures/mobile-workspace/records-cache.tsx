import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {MobileWorkspacePanel,type MobileWorkspaceProject} from '../../../src/MobileWorkspacePanel';
import {RECORD_PROJECTS_FROM_CACHE,remoteProjectOptionsForPicker} from '../../../src/remoteProjectOptionsCache';
import type {MobileWorkspaceRequest,MobileWorkspaceResult} from '../../../src/mobileWorkspaceProtocol';
// 기록 opens on the list this phone remembered (QA 2026-11-10, M2). The Mac then answers with new ids after a restart:
// the chosen project must follow its name, and a project the Mac no longer lists must not stay chosen.
const fixture=window as unknown as Window&{requests:MobileWorkspaceRequest[];arrive:(live:MobileWorkspaceProject[])=>void};fixture.requests=[];
const remembered:MobileWorkspaceProject[]=[{controlId:'old_main',name:'검증 프로젝트'},{controlId:'old_gone',name:'지워진 프로젝트'}];
async function transport(r:MobileWorkspaceRequest):Promise<MobileWorkspaceResult>{
 fixture.requests.push(r);
 return {kind:'workspace',action:'said.list',source:'local',scanComplete:true,hasMore:false,nextBeforeSeq:null,nextOffset:null,records:[]};
}
function Harness(){
 const [live,setLive]=useState<MobileWorkspaceProject[]>([]);
 fixture.arrive=setLive;
 const picker=remoteProjectOptionsForPicker(live,remembered,live.length>0);
 return <MobileWorkspacePanel mode="records" projects={picker.options} projectsNote={picker.fromCache?RECORD_PROJECTS_FROM_CACHE:undefined} available online transport={transport} onDraft={()=>{}}/>;
}
createRoot(document.getElementById('root')!).render(<Harness/>);
