import React,{useEffect,useRef,useState} from 'react';
import {isTauri} from '@tauri-apps/api/core';
import {createCommonMemoryClient,commonMemoryHttpTransport,type CommonMemoryClient} from './commonMemoryClient';
import {startCommonMemoryFollowupPolling} from './commonMemoryFollowupWatcher';
import type {CommonMemoryRecommendation} from './commonMemoryFollowup';

const localClient=createCommonMemoryClient(commonMemoryHttpTransport(isTauri()?'http://127.0.0.1:3001/api/common-memory':undefined));
export function CommonMemoryFollowupNotice({onOpen,client=localClient,hidden=false}:{onOpen:(recommendation:CommonMemoryRecommendation)=>void;client?:CommonMemoryClient;hidden?:boolean}) {
  const [recommendation,setRecommendation]=useState<(CommonMemoryRecommendation & {partial:boolean})|null>(null);
  const hiddenRef=useRef(hidden),poller=useRef<ReturnType<typeof startCommonMemoryFollowupPolling>|null>(null);hiddenRef.current=hidden;
  useEffect(()=>{
    const current=startCommonMemoryFollowupPolling({
      read:async offset=>{const result=await client.updates(offset);return result;},
      hidden:hiddenRef.current,documentVisible:()=>document.visibilityState==='visible',
      result:value=>{setRecommendation({...value,updates:value.updates.filter(update=>update.suggested)});},error:()=>setRecommendation(null),
    });
    poller.current=current;
    const visible=()=>void current.check();document.addEventListener('visibilitychange',visible);
    return ()=>{current.stop();if(poller.current===current)poller.current=null;document.removeEventListener('visibilitychange',visible);};
  },[client]);
  // While the 공통기억 tab is open the notice is hidden and does not poll.
  useEffect(()=>{void poller.current?.setHidden(hidden);},[hidden]);
  if(hidden||!recommendation?.updates.length)return null;
  return <div role="status" className="flex flex-wrap items-center gap-2 border-b border-[var(--line)] bg-[var(--accent-soft)] px-3 py-2 text-sm" data-testid="common-memory-followup-notice">
    <span>공통기억 {recommendation.updates.length}개에 정리할 내용이 모였습니다{recommendation.partial?' · 확인한 범위 기준':''}.</span>
    <button type="button" className="min-h-11 rounded-lg border border-[var(--line)] px-3" onClick={()=>onOpen(recommendation)}>추천 업데이트 보기</button>
  </div>;
}
