import {expect,test} from 'bun:test';
import {mkdtempSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {claudeSavedTail} from '../src/automaticSavedCompaction';
import {canonicalSaveSource} from '../src/memorySaveContract';
import {externalClaudeStatusIdentity,submitBoundClaudeCompaction} from '../src/externalClaudeTerminalCompaction';
import type {EffortFrame} from '../src/workroomEffortRuntime';

const saved='61166901-adc3-4171-a3a6-ec9caa5bc4a4';
const other='41166901-adc3-4171-a3a6-ec9caa5bc4a4';
const cwd='/fixture/project';
const rule='────────────────────────';
function frame(rows:string[],cursorRow=1,cursorCol=2):EffortFrame{
  return {rows,cursorRow,cursorCol,alternate:false};
}
const composer=(draft='')=>frame([rule,'❯\u00a0'+draft,rule,'? for shortcuts'],1,2+draft.length);
const nativeStatus=(id:string)=>frame([rule,'  Settings  Status   Config   Usage   Stats',
  '  Version:  2.1.332','  Session ID:   '+id,'  Session kind: interactive','  cwd: '+cwd,
  '  ←/→ to switch · Esc to close'],6,0);

function fixture(options:{session?:string;draft?:string;takeover?:boolean}={}){
  const writes:string[]=[];
  let visible=composer(options.draft),draft='',revision=0,active=true;
  const result=submitBoundClaudeCompaction({
    sessionId:saved,cwd,read:async()=>visible,output:()=>revision,unchanged:()=>active,writeAllowed:()=>true,
    pause:async()=>{},write:data=>{
      writes.push(data);revision++;
      if(data==='\r'&&draft==='/status'){
        visible=nativeStatus(options.session??saved);
        if(options.takeover)active=false;
      }else if(data==='\x1b'){visible=composer();draft='';}
      else if(data!=='\r'){draft=data;visible=composer(draft);}
      return Buffer.byteLength(data);
    },
  });
  return {writes,result};
}

test('takes a session ID only from the active native Status tab',()=>{
  expect(externalClaudeStatusIdentity(nativeStatus(saved))).toEqual({sessionId:saved,cwd});
  expect(externalClaudeStatusIdentity(frame(['Session ID: '+saved,'❯']))).toBeNull();
});

test('confirms the saved Claude session then submits Compact once',async()=>{
  const f=fixture();
  expect(await f.result).toBe('written');
  expect(f.writes).toEqual(['/status','\r','\x1b','/compact','\r']);
});

test('a new native session is seen and never receives the older save’s Compact',async()=>{
  const f=fixture({session:other});
  expect(await f.result).toBe('rejected');
  expect(f.writes).toEqual(['/status','\r','\x1b']);
});

test('a person’s draft or a takeover prevents an automatic write to their composer',async()=>{
  const draft=fixture({draft:'still typing'});
  expect(await draft.result).toBe('rejected');
  expect(draft.writes).toEqual([]);
  const takeover=fixture({takeover:true});
  expect(await takeover.result).toBe('unknown');
  expect(takeover.writes).toEqual(['/status','\r']);
});

test('Claude cost and prompt bookkeeping can follow a saved answer, but new input cannot',()=>{
  const folder=mkdtempSync(join(tmpdir(),'claude-saved-tail-'));
  try{
    const path=join(folder,saved+'.jsonl');
    const line=(row:Record<string,unknown>)=>JSON.stringify({sessionId:saved,...row})+'\n';
    const answer='assistant-answer';
    const end='system-finished';
    const covered=line({type:'assistant',cwd,uuid:answer,message:{stop_reason:'end_turn'}});
    const tail=line({type:'system',subtype:'turn_duration',cwd,uuid:end,parentUuid:answer})
      +line({type:'cost-state',totalCostUSD:0.12,hasUnknownModelCost:false})
      +line({type:'last-prompt',leafUuid:end});
    const source=canonicalSaveSource({agent:'claude',instanceId:'instance',sessionId:saved,turnId:'test-turn',
      startByte:0,endByte:Buffer.byteLength(covered),sourceDigest:'a'.repeat(64),memoryId:'memory',
      policyEpoch:1,completedAt:100,coverageKind:'complete-turn'});
    const allows=(suffix:string)=>{
      writeFileSync(path,covered+tail+suffix);
      return claudeSavedTail({path,source},statSync(path),cwd);
    };
    expect(allows('')).toBe(true);
    expect(allows(line({type:'cost-state',sessionId:other,totalCostUSD:0.12,hasUnknownModelCost:false}))).toBe(false);
    expect(allows(line({type:'user',cwd,uuid:'new-turn',parentUuid:end,message:{role:'user',content:'New draft was sent'}}))).toBe(false);
  }finally{
    rmSync(folder,{recursive:true,force:true});
  }
});
