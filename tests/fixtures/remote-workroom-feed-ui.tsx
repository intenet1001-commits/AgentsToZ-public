import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {RemoteWorkroomFeed} from '../../src/RemoteWorkroomFeed';
import {useRemoteActivityAcks} from '../../src/useRemoteWorkroomActivity';
import type {AiTerminalRequest,AiTerminalResponse} from '../../src/aiTerminalProtocol';
import '../../src/remote-control-portal.css';

type Pending={host:string;controller:string;request:AiTerminalRequest;resolve:(value:AiTerminalResponse)=>void;reject:(error:Error)=>void};
const pending:Pending[]=[];
const timers=new Map<number,()=>void>(),hotTimers=new Map<number,()=>void>();
const nativeSet=window.setInterval.bind(window),nativeClear=window.clearInterval.bind(window);
window.setInterval=((handler:TimerHandler,delay?:number,...args:any[])=>{
 // Captured, never left to run: the test fires them itself (30 s list/activity look, 5 s hot look).
 if(typeof handler==='function'&&(delay===30_000||delay===5_000)){const id=nativeSet(()=>{},2**30);(delay===30_000?timers:hotTimers).set(id,()=>handler(...args));return id;}
 return nativeSet(handler,delay,...args);
}) as typeof window.setInterval;
window.clearInterval=((id?:number)=>{if(id!==undefined){timers.delete(id);hotTimers.delete(id);}nativeClear(id);}) as typeof window.clearInterval;
/** Another surface of the same page (the Workroom overview stays mounted beside the feed): it must follow at once. */
function AcksMirror({host}:{host:string}){return <output data-testid="acks-mirror">{JSON.stringify(useRemoteActivityAcks(host))}</output>;}
function Fixture(){
 const [host,setHost]=useState('host-a'),[controller,setController]=useState('controller-a'),[ready,setReady]=useState(false),[online,setOnline]=useState(true),[shown,setShown]=useState(true),[opened,setOpened]=useState('');
 Object.assign(window,{feedFixture:{setHost,setController,setReady,setOnline,setShown,pending,opened,activeTimers:()=>timers.size,activeHotTimers:()=>hotTimers.size,tick:()=>{for(const fn of timers.values())fn();},tickHot:()=>{for(const fn of hotTimers.values())fn();},
  resolve:(index:number,value:AiTerminalResponse)=>pending[index]!.resolve(value),reject:(index:number,message:string)=>pending[index]!.reject(new Error(message))}});
 return <><output data-testid="opened">{opened}</output><AcksMirror host={host}/>{shown&&<RemoteWorkroomFeed key={controller} host={host} hostName={host==='host-a'?'Mac A':'Mac B'} online={online} ready={ready}
  projects={[{controlId:'project-a',name:'Project A'},{controlId:'project-b',name:'Project B'}]}
  transport={request=>new Promise((resolve,reject)=>pending.push({host,controller,request,resolve,reject}))} onOpen={(s,needsAnswer)=>setOpened(s.id+(needsAnswer?':answer':''))} onOpenAll={()=>setOpened('all')} onOpenScreen={()=>setOpened('screen-picker')}/>}</>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
