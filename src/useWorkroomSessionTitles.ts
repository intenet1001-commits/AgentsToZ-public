import {useEffect,useState} from 'react';
import type {AiTerminalSummary} from './aiTerminalProtocol';
import {readWorkroomSessionRecords,WORKROOM_TITLE_CHANGED} from './workroomConversationClient';

const noTitles:ReadonlyMap<string,string>=new Map();
/** One exact, bounded lookup per change to the local session roster. Titles are host-owned display metadata. */
export function useWorkroomSessionTitles(enabled:boolean,sessions:readonly AiTerminalSummary[]){
  const key=enabled?JSON.stringify(sessions.slice(0,24).map(s=>({sessionId:s.id,targetId:s.targetId}))):'[]';
  const [snapshot,setSnapshot]=useState({key:'',titles:noTitles});
  useEffect(()=>{
    if(key==='[]')return;
    const targets:{sessionId:string;targetId:string}[]=JSON.parse(key);
    let sequence=0;
    const load=()=>{
      const attempt=++sequence;
      void readWorkroomSessionRecords(targets).then(result=>{
        if(attempt===sequence)setSnapshot({key,titles:new Map(result.records.filter(r=>r.title).map(record=>[record.sessionId,record.title]))});
      }).catch(()=>{ /* Older hosts still show the project's existing session labels. */ });
    };
    load();
    window.addEventListener(WORKROOM_TITLE_CHANGED,load);window.addEventListener('focus',load);
    return()=>{sequence++;window.removeEventListener(WORKROOM_TITLE_CHANGED,load);window.removeEventListener('focus',load);};
  },[key]);
  return snapshot.key===key?snapshot.titles:noTitles;
}
