import {expect,test} from 'bun:test';
import {submitBoundAgyCompaction} from '../src/externalAgyCompaction';
import {saveAgyContextReadingMatches} from '../src/agyWorkroomContext';
import type {EffortFrame} from '../src/workroomEffortRuntime';

test('external Antigravity uses only idle high pressure from the exact saved transcript',()=>{
  const digest='a'.repeat(64),sample={sessionId:'original',transcriptDirDigest:digest,capturedAt:310000,usedPercent:81};
  expect(saveAgyContextReadingMatches(sample,'original',digest,310005)).toBe(true);
  expect(saveAgyContextReadingMatches(sample,'different',digest,310005)).toBe(false);
  expect(saveAgyContextReadingMatches(sample,'original','b'.repeat(64),310005)).toBe(false);
  expect(saveAgyContextReadingMatches({...sample,usedPercent:79},'original',digest,310005)).toBe(false);
  expect(saveAgyContextReadingMatches(sample,'original',digest,620005)).toBe(false);
});

function attempt(startDraft='',stopDuringStage=false){
  let draft=startDraft,active=true;
  const writes:string[]=[];
  const outcome=submitBoundAgyCompaction({
    read:async():Promise<EffortFrame>=>({rows:['> '+draft,'──────────','No matches'],cursorRow:0,cursorCol:2+draft.length,alternate:false}),
    active:()=>active,
    write(data){writes.push(data);draft=data;return data.length;},
    pause:async ms=>{if(ms===240&&stopDuringStage)active=false;},
  });
  return {outcome,writes};
}

test('native command is submitted once after its exact draft is visible',async()=>{
  const result=attempt();
  expect(await result.outcome).toBe('written');
  expect(result.writes).toEqual(['/compact','\r']);
});

test('respect a written draft and stop before entering when the input fence changes',async()=>{
  const original=attempt('keep this draft');
  expect(await original.outcome).toBe('rejected');
  expect(original.writes).toEqual([]);
  const changed=attempt('',true);
  expect(await changed.outcome).toBe('unknown');
  expect(changed.writes).toEqual(['/compact']);
});
