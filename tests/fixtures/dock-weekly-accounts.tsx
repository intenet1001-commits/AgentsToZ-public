import React from 'react';
import {createRoot} from 'react-dom/client';
import {DockWeeklyUsage} from '../../src/components/DockWeeklyUsage';
import '../../src/components/AgentsToZVoiceDock.css';
let nextTimer=0;
const timers=new Map<number,()=>void>();
const nativeSet=window.setInterval.bind(window),nativeClear=window.clearInterval.bind(window);
window.setInterval=((handler:TimerHandler,delay?:number,...args:any[])=>{
 if(delay===5000&&typeof handler==='function'){
  const id=-(++nextTimer);timers.set(id,()=>handler(...args));return id;
 }
 return nativeSet(handler,delay,...args);
}) as typeof window.setInterval;
window.clearInterval=((id?:number)=>{if(id!==undefined)timers.delete(id);nativeClear(id);}) as typeof window.clearInterval;
const root=createRoot(document.getElementById('root')!);
Object.assign(window,{dockFixture:{tick:()=>{for(const fn of timers.values())fn();},timerCount:()=>timers.size,unmount:()=>root.unmount()}});
root.render(<DockWeeklyUsage/>);
