import {externalCliPrompt} from './externalCliEffort';
import {workroomScreenAwaitsAnswer} from './workroomRouteDelivery';
import {effortComposerEmpty, type EffortFrame} from './workroomEffortRuntime';

type StatusIdentity={sessionId:string;cwd:string};

/** The interactive native Status tab, as displayed by Claude Code 2.1.332. */
export function externalClaudeStatusIdentity(frame:EffortFrame|null):StatusIdentity|null{
  if(!frame)return null;
  const rows=frame.rows.map(row=>row.trim()).filter(Boolean);
  const footer=rows.length-1;
  if(!/^←\/→ to switch · Esc to close$/.test(rows[footer]??''))return null;
  const tabs=rows.findLastIndex(row=>/^Settings\s+Status\s+Config\s+Usage(?:\s+Stats)?$/.test(row));
  if(tabs<0||tabs>=footer)return null;
  const fields=rows.slice(tabs+1,footer);
  const session=fields.filter(row=>/^Session ID:\s+[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(row));
  const cwd=fields.filter(row=>/^cwd:\s+\//.test(row));
  if(session.length!==1||cwd.length!==1||!fields.some(row=>/^Session kind:\s+interactive$/.test(row)))return null;
  return {sessionId:session[0]!.slice('Session ID:'.length).trim(),cwd:cwd[0]!.slice('cwd:'.length).trim()};
}

function idleClaudeComposer(frame:EffortFrame|null):boolean{
  if(!frame||!effortComposerEmpty(frame,'claude'))return false;
  const row=frame.cursorRow;
  const current=frame.rows[row]??'';
  return /^\s*❯(?:\s|$)/.test(current)
    &&/^[\s─━]{5,}$/.test(frame.rows[row-1]??'')
    &&/^[\s─━]{5,}$/.test(frame.rows[row+1]??'')
    &&!frame.rows.slice(row+1).some(line=>/esc to interrupt/i.test(line));
}

export async function submitBoundClaudeCompaction(input:{
  sessionId:string;cwd:string;read:()=>Promise<EffortFrame|null>;output:()=>number;
  write:(data:string)=>number;unchanged:()=>boolean;writeAllowed:()=>boolean;
  pause:(ms:number)=>Promise<void>;
}):Promise<'written'|'rejected'|'unknown'>{
  const active=()=>input.unchanged()&&input.writeAllowed();
  async function waitFor<T>(observe:(frame:EffortFrame|null)=>T|null):Promise<T|null>{
    for(let attempt=0;attempt<30;attempt++){
      if(!active())return null;
      const found=observe(await input.read());
      if(found!==null)return found;
      await input.pause(35);
    }
    return null;
  }
  const enter=async(command:string):Promise<boolean>=>{
    if(!active()||input.write(command)!==command.length)return false;
    const staged=await waitFor(frame=>externalCliPrompt(frame,'claude')===command?true:null);
    return !!staged&&active()&&input.write('\r')===1;
  };
  if(!idleClaudeComposer(await input.read())||!active())return 'rejected';
  const previous=input.output();
  if(!await enter('/status'))return 'unknown';
  const status=await waitFor(frame=>input.output()!==previous?externalClaudeStatusIdentity(frame):null);
  if(!status||!active())return 'unknown';
  const same=status.sessionId===input.sessionId&&status.cwd===input.cwd;
  const current=externalClaudeStatusIdentity(await input.read());
  if(!current||current.sessionId!==status.sessionId||current.cwd!==status.cwd||!active()||input.write('\x1b')!==1)
    return 'unknown';
  if(!await waitFor(frame=>idleClaudeComposer(frame)&&!workroomScreenAwaitsAnswer(frame?.rows)?true:null))return 'unknown';
  if(!same)return 'rejected';
  return await enter('/compact')?'written':'unknown';
}
