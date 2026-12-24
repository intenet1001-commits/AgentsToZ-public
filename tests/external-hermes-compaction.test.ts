import {expect,test} from 'bun:test';
import {submitBoundHermesCompaction} from '../src/externalHermesCompaction';
import type {EffortFrame} from '../src/workroomEffortRuntime';

const sessionId='local-original-hermes-session';

function frame(status:string[],draft=''):EffortFrame {
  const rows=['previous output',...status,'☤ claude-sonnet │ 52K/64K pinned │ [████████░░] 81%',
    '────────────────────',('❯ '+draft).trimEnd(),'────────────────────'];
  return {rows,cursorRow:rows.length-2,cursorCol:2+draft.length,alternate:false};
}

function nativeStatus(id:string,used:string):string[] {
  return ['⚙️  /status','Hermes CLI Status','',`Session ID: ${id}`,
    `Context: 19% left · ${used} / 64,000 tokens used`,'Agent Running: No'];
}

function attempt(options:{status?:string[];previous?:string[];draft?:string;takeover?:boolean}={}){
  const writes:string[]=[];
  let status=options.previous??[],draft=options.draft??'',active=true;
  const result=submitBoundHermesCompaction({
    sessionId,read:async()=>frame(status,draft),active:()=>active,
    write(data){
      writes.push(data);
      if(data==='\r'){
        if(draft==='/status ')status=options.status??nativeStatus(sessionId,'52,012');
        draft='';
      }else draft=data;
      return data.length;
    },
    pause:async ms=>{if(ms===300&&draft==='/compress '&&options.takeover)active=false;},
  });
  return {result,writes};
}

test('fresh native status proves the exact idle Hermes session before sending Compress once',async()=>{
  const {result,writes}=attempt();
  expect(await result).toBe('written');
  expect(writes).toEqual(['/status ','\r','/compress ','\r']);
});

test('a different session, low pressure, or stale status cannot authorize Compress',async()=>{
  for(const status of [nativeStatus('local-different-session','52,012'),nativeStatus(sessionId,'50,012')]){
    const {result,writes}=attempt({status});
    expect(await result).toBe('rejected');
    expect(writes).toEqual(['/status ','\r']);
  }
  const status=nativeStatus(sessionId,'52,012');
  const stale=attempt({status,previous:status});
  expect(await stale.result).toBe('unknown');
  expect(stale.writes).toEqual(['/status ','\r']);
});

test('preserve a typed draft and stop before submitting if a person takes over',async()=>{
  const started=attempt({draft:'human draft'});
  expect(await started.result).toBe('rejected');
  expect(started.writes).toEqual([]);
  const takeover=attempt({takeover:true});
  expect(await takeover.result).toBe('unknown');
  expect(takeover.writes).toEqual(['/status ','\r','/compress ']);
});
