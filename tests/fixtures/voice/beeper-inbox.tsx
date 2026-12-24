import React,{useMemo,useState} from 'react';import {createRoot} from 'react-dom/client';
import {DockBeeperInbox} from '../../../src/components/DockBeeperInbox';
import type {BeeperTransport} from '../../../src/beeperLocalClient';
import type {BeeperQuestionView} from '../../../src/beeperLocalProtocol';
const f=window as any;f.calls=[];f.media=0;f.connections=0;f.opened=0;f.roomsOpened=0;f.fail=false;f.hold=false;f.lost=false;f.listInFlight=0;f.maxListInFlight=0;
const unavailable=new URLSearchParams(location.search).has('unavailable');
Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:()=>{f.media++;throw Error('fixture must not capture');}}});
window.WebSocket=class{constructor(){f.connections++;throw Error('fixture must not connect');}} as any;
const question:BeeperQuestionView={id:'question_01',revision:1,state:'pending',label:'예시 프로젝트',agent:'codex',prompt:'변경 내용을 확인한 후 진행할까요?\n1. 이번만 진행\n2. 원래 화면에서 확인',options:[{optionId:'number_1',label:'이번만 진행'}],createdAt:1000,expiresAt:9999999999999,targetId:'project_01',sessionId:'session_01'};
const transport:BeeperTransport=async request=>{
 f.calls.push(request);
 if(request.operation==='list'){
   f.listInFlight++;f.maxListInFlight=Math.max(f.maxListInFlight,f.listInFlight);
   try{
   if(f.fail)throw Error('fixture unavailable');
   const result=unavailable?{questions:[],unavailable:1}:{questions:[structuredClone(question)],unavailable:0};
   if(f.hold)await new Promise<void>(resolve=>{f.releaseList=resolve;});return result;
   }finally{f.listInFlight--;}
 }
 if(request.operation==='reply'){
   if(f.lost){f.lostReceipt={id:question.id,state:'input-sent',revision:question.revision+1};throw Error('fixture lost response');}question.state='input-sent';question.revision++;return {receipt:{id:question.id,state:question.state,revision:question.revision}};
 }
 return {receipt:f.lostReceipt??{id:question.id,state:question.state,revision:question.revision}};
};
function Fixture(){
 const [mounted,setMounted]=useState(true),[connection,setConnection]=useState(0);
 const connectedTransport=useMemo<BeeperTransport>(()=>async request=>{
  const result=await transport(request);return connection&&'questions' in result?{...result,questions:result.questions.map(q=>({...q,label:'재연결된 프로젝트'}))}:result;
 },[connection]);
 return <main style={{maxWidth:480,margin:'12px auto',padding:8}}><button onClick={()=>setMounted(false)}>검사 화면 닫기</button><button onClick={()=>setConnection(v=>v+1)}>목록 연결 바꾸기</button>{mounted&&<DockBeeperInbox transport={connectedTransport} onOpenWorkroom={()=>f.opened++} onOpenRooms={()=>f.roomsOpened++}/>}</main>;
}
const fixture=<Fixture/>;
createRoot(document.getElementById('root')!).render(new URLSearchParams(location.search).has('strict')?<React.StrictMode>{fixture}</React.StrictMode>:fixture);
