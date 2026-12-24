import {homedir} from 'node:os';
import {join} from 'node:path';
import {saveAgyContextReadingMatches,type AgyWorkroomContext} from './agyWorkroomContext';
import {savedAgyCompactionEvidence} from './agyMemoryBridge';
import {externalCliPrompt} from './externalCliEffort';
import {startExternalTurnCompactionListener} from './externalTurnCompaction';
import {effortComposerEmpty,type EffortFrame} from './workroomEffortRuntime';

type Result='written'|'rejected'|'unknown';
const command='/compact';

export async function submitBoundAgyCompaction(input:{
  read:()=>Promise<EffortFrame|null>;
  write:(data:string)=>number;
  active:()=>boolean;
  pause:(ms:number)=>Promise<void>;
}):Promise<Result>{
  const frame=await input.read();
  if(!effortComposerEmpty(frame,'agy')||!input.active())return 'rejected';
  if(input.write(command)!==command.length)return 'unknown';
  for(let attempt=0;attempt<30&&input.active();attempt++){
    const current=await input.read();
    if(externalCliPrompt(current,'agy')===command){
      // Let the native slash-command chooser render before entering its exact command.
      await input.pause(240);
      const confirmed=await input.read();
      return externalCliPrompt(confirmed,'agy')===command&&input.active()&&input.write('\r')===1?'written':'unknown';
    }
    await input.pause(50);
  }
  return 'unknown';
}

export function startExternalAgyCompaction(input:{
  appDataRoot:string;cwd:string;home?:string;capability:string;childPid:number;
  context:AgyWorkroomContext;
  read:()=>Promise<EffortFrame|null>;
  write:(data:string)=>number;
  inputStillIdle:()=>null|(()=>boolean);
  pause:(ms:number)=>Promise<void>;
}):(()=>void)|null{
  const root=join(input.home??homedir(),'.gemini');
  const roots=['antigravity-cli','antigravity','antigravity-ide'].map(name=>join(root,name,'brain'));
  return startExternalTurnCompactionListener({...input,agent:'agy',
    evidence:(source,digest)=>digest?savedAgyCompactionEvidence(source,input.cwd,digest,roots):null,
    submit:async(sessionId,verify,digest)=>{
      const idle=input.inputStillIdle();
      const active=()=>!!idle?.()&&!!digest&&saveAgyContextReadingMatches(input.context.read(),sessionId,digest,Date.now())&&verify();
      return submitBoundAgyCompaction({read:input.read,write:input.write,active,pause:input.pause});
    },
  });
}
