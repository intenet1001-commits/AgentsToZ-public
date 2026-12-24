import {realpathSync} from 'node:fs';
import {join} from 'node:path';
import {stringWidth} from 'bun';
import {ExternalTurnCompactions,startExternalTurnCompactionListener} from './externalTurnCompaction';
import {hermesCompactionEvidence} from './hermesMemoryEvidence';
import type {MemorySaveSource} from './memorySaveContract';
import {hermesFirstRequestReady,type EffortFrame} from './workroomEffortRuntime';

export const HERMES_EXTERNAL_PID = 'AGENTSTOZ_HERMES_EXTERNAL_PID';
export const HERMES_EXTERNAL_CAPABILITY = 'AGENTSTOZ_HERMES_EXTERNAL_CAPABILITY';
const TURN=/^hermes_([a-f0-9]{32})_([a-f0-9]{32})$/;
type Result='written'|'rejected'|'unknown';

function savedTurnEvidence(path:string,cwd:string,source:MemorySaveSource,now:()=>number) {
  const turn=TURN.exec(source.turnId);
  if(!turn)return null;
  return hermesCompactionEvidence(path,cwd,source.sessionId,{
    first:turn[1]!,last:turn[2]!,completedAt:source.completedAt,digest:source.sourceDigest,
  },now);
}

/** The already-open terminal must prove a fresh native status block before it receives Compress. */
export async function submitBoundHermesCompaction(input:{
  sessionId:string;
  read:()=>Promise<EffortFrame|null>;
  write:(data:string)=>number;
  active:()=>boolean;
  pause:(ms:number)=>Promise<void>;
}):Promise<Result> {
  const statusOf=(frame:EffortFrame|null)=>{
    if(!frame||!hermesFirstRequestReady(frame)||frame.alternate)return null;
    const top=frame.rows.findLastIndex(row=>/^\s*Hermes (?:CLI )?Status\s*$/i.test(row));
    if(top<=0||top>=frame.cursorRow||!/^\s*⚙\uFE0F?\s+\/status\s*$/.test(frame.rows[top-1]??''))return null;
    const rows=frame.rows.slice(top+1,Math.min(top+15,frame.cursorRow));
    const ids=rows.flatMap(row=>/^\s*Session ID:\s+([A-Za-z0-9_-]+)\s*$/.exec(row)?.[1]??[]);
    const usage=rows.flatMap(row=>/^\s*Context:\s+(?:\d+% left\s+·\s+)?([0-9,]+)\s*\/\s*([0-9,]+) tokens used\s*$/.exec(row)??[]);
    const match=usage.length===3?usage:null;
    if(ids.length!==1||!match||!rows.some(row=>/^\s*Agent Running:\s+No\s*$/i.test(row)))return null;
    const used=Number(match[1]!.replaceAll(',','')),limit=Number(match[2]!.replaceAll(',',''));
    return Number.isSafeInteger(used)&&Number.isSafeInteger(limit)&&limit>0&&used>=0&&used<=limit
      ?{id:ids[0]!,pressure:used/limit,signature:JSON.stringify([top,rows])}:null;
  };
  const wait=async<T>(predicate:(frame:EffortFrame|null)=>T|null):Promise<T|null>=>{
    for(let attempt=0;attempt<30&&input.active();attempt++){
      const result=predicate(await input.read());
      if(result!==null&&input.active())return result;
      await input.pause(50);
    }
    return null;
  };
  const enter=async(command:string):Promise<boolean>=>{
    const stagedCommand=(frame:EffortFrame|null)=>{
      if(!frame||frame.alternate)return false;
      const shown=frame.rows[frame.cursorRow]?.trimEnd();
      const expected='❯ '+command;
      // xterm may trim the command's trailing space while retaining its cursor cell.
      if(shown!==expected.trimEnd()||frame.cursorCol!==stringWidth(expected))return false;
      return hermesFirstRequestReady({...frame,cursorCol:2});
    };
    if(!input.active()||input.write(command)!==command.length)return false;
    const staged=await wait(frame=>stagedCommand(frame)?true:null);
    if(!staged)return false;
    await input.pause(300);
    const frame=await input.read();
    return input.active()&&stagedCommand(frame)&&input.write('\r')===1;
  };
  const current=await input.read();
  if(!current||current.alternate||!hermesFirstRequestReady(current)||!input.active())return 'rejected';
  const previous=statusOf(current);
  if(!await enter('/status '))return 'unknown';
  const status=await wait(frame=>{
    const value=statusOf(frame);
    return value&&value.signature!==previous?.signature?value:null;
  });
  if(!status)return 'unknown';
  if(status.id!==input.sessionId||status.pressure<0.8)return 'rejected';
  const confirmed=statusOf(await input.read());
  if(confirmed?.signature!==status.signature||!input.active())return 'rejected';
  return await enter('/compress ')?'written':'unknown';
}

export function startExternalHermesCompactionListener(input:{
  appDataRoot:string;cwd:string;hermesHome:string;capability:string;childPid:number;
  submit:(sessionId:string,verify:()=>boolean)=>Promise<Result>;
}):(()=>void)|null {
  return startExternalTurnCompactionListener({...input,agent:'hermes',
    evidence:source=>savedTurnEvidence(join(realpathSync(input.hermesHome),'state.db'),input.cwd,source,Date.now),
  });
}

export class ExternalHermesCompactions extends ExternalTurnCompactions {
  constructor(appDataRoot:string){super(appDataRoot,'hermes');}
}
