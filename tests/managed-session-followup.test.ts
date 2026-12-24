import {expect, test} from 'bun:test';
import {Database} from 'bun:sqlite';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {LiveDesktopTurn} from '../src/liveDesktopComposer';
import {LiveExternalInputBlocked} from '../src/liveExternalInput';
import {ManagedSessionFollowup} from '../src/managedSessionFollowup';
import {sendManagedOrcaChat} from '../src/managedOrcaChatFollowup';
import {parseManagedSessionFollowup, type ManagedSessionFollowupRequest} from '../src/managedSessionFollowupProtocol';
import {WorkroomConversationJournal} from '../src/workroomConversationJournal';

const sessionNumber = 'atzs_' + 'a'.repeat(32);
const address = {sessionNumber, requestId:'exact-request'};
const sendInput = {operation:'send', ...address, text:'Continue the current task.'} as const;
const resultInput = {operation:'result', ...address} as const;
const checkout = 'verified-checkout';
const allowed = () => true;

function fixture() {
  const home = mkdtempSync(join(tmpdir(),'managed-followup-'));
  let time=Date.now();
  const now=()=>time;
  const clock=()=>new Date(now()).toISOString();
  const journalPath=join(home,'workroom-history-v1','history.sqlite');
  let journal = new WorkroomConversationJournal(home,clock);
  let host = new ManagedSessionFollowup(() => journal,now);
  function restart() {
    host.dispose();
    journal.close();
    journal = new WorkroomConversationJournal(home,clock);
    host = new ManagedSessionFollowup(() => journal,now);
  }
  function close() {
    host.dispose();
    journal.close();
    rmSync(home, {recursive:true,force:true});
  }
  return {get host(){return host;},restart,close,advance:(ms:number)=>{time+=ms;},
    readJournal:()=>readFileSync(journalPath),corruptAnswer:()=>{
      const db=new Database(journalPath);
      try {db.run("UPDATE workroom_managed_followup_results SET tag=zeroblob(16)");} finally {db.close();}
    }};
}

test('same request delivers once and returns only its original completed answer', async () => {
  const f = fixture();
  try {
    let calls=0, disposed=0;
    let snapshot={accepted:false,completed:false,output:'previous text'};
    const submit=async(active:()=>boolean):Promise<LiveDesktopTurn>=>{
      expect(active()).toBe(true);
      calls++;
      return {read:()=>snapshot,dispose:()=>{disposed++;}};
    };
    const send=(input:ManagedSessionFollowupRequest)=>f.host.perform('user','project',checkout,input,allowed,submit);
    expect(send(sendInput)).toMatchObject({state:'submitting',accepted:false});
    expect(send(sendInput)).toMatchObject({state:'submitting',accepted:false});
    expect(()=>send({...sendInput,text:'other draft'})).toThrow('같은 요청 ID');
    expect(()=>send({...sendInput,sessionNumber:'atzs_'+'b'.repeat(32)})).toThrow('같은 요청 ID');
    await Bun.sleep(0);
    expect(send(resultInput)).toMatchObject({state:'observing',accepted:false});
    expect(send(resultInput)).not.toHaveProperty('output');
    snapshot={accepted:true,completed:false,output:'partial answer'};
    expect(send(resultInput)).toMatchObject({state:'observing',accepted:true});
    expect(send(resultInput)).not.toHaveProperty('output');
    snapshot={accepted:true,completed:true,output:'원래 답변'};
    expect(send(resultInput)).toEqual({...address,state:'completed',accepted:true,output:'원래 답변'});
    expect(send(sendInput)).toMatchObject({state:'completed',output:'원래 답변'});
    expect(()=>f.host.perform('user','other-project',checkout,resultInput,allowed,submit)).toThrow('요청 기록이 없습니다');
    expect(()=>f.host.perform('user','project','replaced-checkout',resultInput,allowed,submit)).toThrow('같은 요청 ID');
    expect(()=>f.host.perform('other-user','project',checkout,resultInput,allowed,submit)).toThrow('요청 기록이 없습니다');
    expect(calls).toBe(1);
    expect(disposed).toBe(1);
    f.restart();
    expect(f.readJournal().includes(Buffer.from('원래 답변'))).toBe(false);
    expect(f.readJournal().includes(Buffer.from(sendInput.text))).toBe(false);
    expect(send(resultInput)).toMatchObject({state:'completed',accepted:true,output:'원래 답변'});
    expect(send(sendInput)).toMatchObject({state:'completed',accepted:true,output:'원래 답변'});
    f.advance(15*60_000);
    expect(send(resultInput)).toMatchObject({state:'unknown',accepted:true});
    expect(send(sendInput)).toMatchObject({state:'unknown',accepted:true});
    expect(calls).toBe(1);
  } finally {f.close();}
});

test('permission loss and uncertain sends do not expose or replay a response', async () => {
  const f = fixture();
  try {
    let permit=true, calls=0;
    const submit=async()=>{calls++;throw Error('disconnected after dispatch');};
    const send=(input:ManagedSessionFollowupRequest)=>f.host.perform('user','project',checkout,input,()=>permit,submit);
    expect(send(sendInput).state).toBe('submitting');
    await Bun.sleep(0);
    expect(send(resultInput)).toMatchObject({state:'unknown',accepted:false});
    permit=false;
    expect(()=>send(resultInput)).toThrow('프로젝트 연결을 다시');
    permit=true;
    f.restart();
    expect(send(sendInput)).toMatchObject({state:'unknown',accepted:false});
    expect(calls).toBe(1);
  } finally {f.close();}
});

test('app-scoped refusal has its own terminal receipt and no retry of the same request', async () => {
  const f = fixture();
  try {
    let calls=0;
    const submit=async()=>{calls++;throw new LiveExternalInputBlocked('원래 앱 승인 필요');};
    const perform=(input:ManagedSessionFollowupRequest)=>f.host.perform('user','project',checkout,input,allowed,submit);
    perform(sendInput);
    await Bun.sleep(0);
    expect(perform(resultInput)).toMatchObject({state:'blocked',accepted:false,message:'원래 앱 승인 필요'});
    f.restart();
    expect(perform(sendInput)).toMatchObject({state:'blocked',accepted:false});
    expect(calls).toBe(1);
  } finally {f.close();}
});

test('the protocol requires the address and allows plain text only on send', () => {
  expect(parseManagedSessionFollowup({...sendInput,text:'첫 줄\r\n둘째 줄'})).toEqual({...sendInput,text:'첫 줄\n둘째 줄'});
  expect(parseManagedSessionFollowup(resultInput)).toEqual(resultInput);
  for (const input of [
    {...sendInput,sessionNumber:'native-path'}, {...sendInput,requestId:''}, {...sendInput,text:'/exit'},
    {...sendInput,text:'\0'}, {...sendInput,text:'가'.repeat(1334)}, {...resultInput,text:'ignored'},
    {...sendInput,cwd:'/unregistered'}, {operation:'send', sessionNumber,requestId:'exact-request'},
  ]) expect(()=>parseManagedSessionFollowup(input)).toThrow();
});

test('a result wait wakes for the same receipt and an aborted waiter leaves the turn alone', async () => {
  const f=fixture();
  try {
    let changed:()=>void=()=>{};
    let answer={accepted:true,completed:false,output:'in progress'};
    let sends=0, disposed=0;
    const submit=async()=>{
      sends++;
      return {
        read:()=>answer, watchReceipt:(listener:()=>void)=>{changed=listener;return ()=>{changed=()=>{};};},
        dispose:()=>{disposed++;},
      };
    };
    f.host.perform('user','project',checkout,sendInput,allowed,submit);
    await Bun.sleep(0);
    const wait={...resultInput,waitMs:1000};
    const abort=new AbortController();
    const canceled=f.host.result('user','project',checkout,wait,allowed,abort.signal);
    abort.abort();
    await expect(canceled).rejects.toThrow();
    expect(disposed).toBe(0);
    const pending=f.host.result('user','project',checkout,wait,allowed,new AbortController().signal);
    answer={accepted:true,completed:true,output:'정확한 결과'};
    changed();
    await expect(pending).resolves.toMatchObject({state:'completed',output:'정확한 결과'});
    expect(sends).toBe(1);
    expect(disposed).toBe(1);
  } finally {f.close();}
});

test('completed output is UTF-8 bounded and a damaged envelope cannot be recovered or replayed', async () => {
  const f=fixture();
  try {
    let sends=0;
    const output='\\"한\n'.repeat(2000);
    const submit=async()=>{
      sends++;
      return {read:()=>({accepted:true,completed:true,output})};
    };
    const perform=(input:ManagedSessionFollowupRequest)=>f.host.perform('user','project',checkout,input,allowed,submit);
    perform(sendInput);
    await Bun.sleep(0);
    const reply=perform(resultInput);
    expect(reply).toMatchObject({state:'completed',truncated:true});
    expect(Buffer.byteLength(reply.output!)).toBeLessThanOrEqual(8000);
    expect(reply.output).not.toContain('\ufffd');
    f.restart();
    expect(perform(resultInput)).toEqual(reply);
    f.corruptAnswer();
    expect(perform(resultInput)).not.toHaveProperty('output');
    expect(perform(sendInput)).toMatchObject({state:'unknown',accepted:true});
    expect(sends).toBe(1);
  } finally {f.close();}
});


const orcaChat = {orcaSessionId:'9eaa6d67-2767-47f7-80dd-ef94b13bebc8', worktreeId:'exact-workspace', runtimeId:'local-runtime'};
const nativeRequestId = 'orca-request-1';
function orcaChatFixture(options: {worktreeId?:string; mode?:'shared'|'fenced-after-read'|'shortened'|'no-marker'|'lost-send'|'changed-runtime'} = {}) {
  const commands: string[][] = [];
  let prompt = '', waits = 0;
  const msg = (role:string, text:string) => ({kind:'message', role, text});
  const run = async (args:string[]) => {
    commands.push(args);
    expect(args.slice(-2)).toEqual(['--environment','local']);
    const ok = (result:unknown, runtimeId=orcaChat.runtimeId) => ({ok:true, result, runtimeId});
    switch (args[1]) {
      case 'show':
        return ok({kind:'chat',orcaSessionId:orcaChat.orcaSessionId,
          places:[{kind:'chat',hostId:'local',orcaSessionId:orcaChat.orcaSessionId,worktreeId:options.worktreeId??orcaChat.worktreeId}]});
      case 'send':
        expect(args[2]).toBe('orca_session_id:'+orcaChat.orcaSessionId);
        expect(args).not.toContain('--now');
        prompt=args[3]!;
        expect(prompt).toMatch(/^\[AgentsToZ [a-f0-9-]+\]\n\nContinue the current task[.]$/);
        if(options.mode==='lost-send') throw Error('transport timed out');
        return ok({status:'accepted',receipt:{requestId:nativeRequestId,orcaSessionId:orcaChat.orcaSessionId,
          v:1,kind:'chat',delivery:'admitted_queued'}});
      case 'wait':
        expect(args[2]).toBe(nativeRequestId);
        waits++;
        return ok({requestId:nativeRequestId,orcaSessionId:orcaChat.orcaSessionId,
          status:options.mode==='fenced-after-read'&&waits===2?'fenced':'done',outcome:'success',
          turn:options.mode==='shared'?'shared':'own'},options.mode==='changed-runtime'?'new-runtime':orcaChat.runtimeId);
      case 'read':
        return ok({orcaSessionId:orcaChat.orcaSessionId,kind:'chat',source:'chat',entries:[
          msg('assistant','이전 답변'),
          msg('user',options.mode==='no-marker'?'Unrelated request':prompt),
          {...msg('assistant','원래 Orca 요청의 응답'),shortened:options.mode==='shortened'||undefined},
          msg('user','Next request'),msg('assistant','다음 요청의 응답'),
        ]});
      default: throw Error('Unexpected Orca command');
    }
  };
  return {run, verbs:()=>commands.map(args=>args[1])};
}

test('Grok-style Orca follow-up sends once and recovers only the reply from the marked original request', async()=>{
  const f=fixture(), orca=orcaChatFixture();
  try{
    const send=(active:()=>boolean)=>sendManagedOrcaChat(orcaChat,sendInput.text,orca.run,active,allowed,async()=>true);
    const submit=()=>f.host.perform('user','project',checkout,sendInput,allowed,send);
    expect(submit().state).toBe('submitting');
    expect(submit().state).toBe('submitting');
    const read=()=>f.host.result('user','project',checkout,{...resultInput,waitMs:1000},allowed,new AbortController().signal);
    let result=await read();
    if (result.state==='observing') result=await read();
    expect(result).toMatchObject({state:'completed',accepted:true,output:'원래 Orca 요청의 응답'});
    f.restart();
    expect(await read()).toMatchObject({state:'completed',output:'원래 Orca 요청의 응답'});
    expect(submit().state).toBe('completed');
    expect(orca.verbs()).toEqual(['show','send','wait','read','wait']);
  }finally{f.close();}
});

test('changed Orca workspace or a withdrawn app grant blocks before sending', async()=>{
  const moved=orcaChatFixture({worktreeId:'other-workspace'}), denied=orcaChatFixture();
  await expect(sendManagedOrcaChat(orcaChat,sendInput.text,moved.run,allowed,allowed,async()=>true)).rejects.toThrow(LiveExternalInputBlocked);
  await expect(sendManagedOrcaChat(orcaChat,sendInput.text,denied.run,allowed,allowed,async()=>false)).rejects.toThrow(LiveExternalInputBlocked);
  expect(moved.verbs()).toEqual(['show']);
  expect(denied.verbs()).toEqual(['show']);
});

test.each(['shared','fenced-after-read','shortened','no-marker','lost-send','changed-runtime'] as const)(
  'Orca follow-up discards %s without retrying or returning another reply',async mode=>{
    const f=fixture(),orca=orcaChatFixture({mode});
    try{
      const send=(active:()=>boolean)=>sendManagedOrcaChat(orcaChat,sendInput.text,orca.run,active,allowed,async()=>true);
      const submit=()=>f.host.perform('user','project',checkout,sendInput,allowed,send);
      submit();
      const read=()=>f.host.result('user','project',checkout,{...resultInput,waitMs:1000},allowed,new AbortController().signal);
      let result=await read();
      if(result.state==='observing')result=await read();
      expect(result.state).toBe('unknown');
      expect(result).not.toHaveProperty('output');
      expect(submit().state).toBe('unknown');
      expect(orca.verbs().filter(verb=>verb==='send')).toHaveLength(1);
    }finally{f.close();}
  });
