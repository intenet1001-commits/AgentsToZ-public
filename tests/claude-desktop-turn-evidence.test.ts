import {appendFileSync,mkdirSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {expect,test} from 'bun:test';
import {createClaudeDesktopTurnBinder} from '../src/computerUseEffortClaudeTurn';
import {createPaseoTurnBinder} from '../src/computerUseEffortPaseoTurn';

const title='대화별 확인';
const chosen={model:'Sonnet 5.5',modelId:'claude-sonnet-5-5',effort:'high' as const};
const baseline=(sessionId:string)=>({sessionId,entrypoint:'claude-desktop',isSidechain:false,timestamp:'2026-11-26T02:00:00Z'});
const assistant=(sessionId:string,model:string,effort:string)=>({...baseline(sessionId),type:'assistant',uuid:crypto.randomUUID(),
  madeBy:'model',message:{model},perTurnEffort:effort});
const human=(sessionId:string)=>({...baseline(sessionId),type:'user',uuid:crypto.randomUUID(),turnOrigin:'human',clientPlatform:'desktop_app'});
const encode=(...rows:object[])=>rows.map(row=>JSON.stringify(row)+'\n').join('');

test('reads the runtime model and per-turn effort after the next real request in the same Claude desktop transcript',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'atz-claude-turn-'));
  const id=crypto.randomUUID(),path=join(directory,id+'.jsonl');
  try {
    writeFileSync(path,encode({type:'custom-title',customTitle:title,sessionId:id},assistant(id,'claude-opus-5-5','xhigh')));
    const bind=createClaudeDesktopTurnBinder(()=>[path]);
    expect(await bind('다른 대화',chosen)).toBe('target-unconfirmed');
    const binding=await bind(title,chosen);
    if(typeof binding==='string')throw Error(binding);
    expect(binding.starting).toMatchObject({model:'claude-opus-5-5',effort:'xhigh'});
    const next=binding.mark()!;
    appendFileSync(path,encode({...human(id),turnOrigin:undefined,rowSource:'local'},assistant(id,'claude-sonnet-5-5','high')));
    expect(next()).toEqual({state:'awaiting-next-request'});
    appendFileSync(path,encode(human(id),assistant(id,'claude-sonnet-5-5','high')));
    expect(next()).toMatchObject({state:'observed',source:'claude-desktop-transcript',matches:true,
      previous:{model:'claude-opus-5-5',effort:'xhigh'},next:{model:'claude-sonnet-5-5',effort:'high'}});
    const second=crypto.randomUUID(),twin=join(directory,second+'.jsonl');
    writeFileSync(twin,encode({type:'custom-title',customTitle:title,sessionId:second},assistant(second,'claude-opus-5-5','xhigh')));
    expect(await createClaudeDesktopTurnBinder(()=>[path,twin])(title,chosen)).toBe('target-unconfirmed');
  }finally{rmSync(directory,{recursive:true,force:true});}
});

test('automatic Claude selection binds a same-generation model and refuses a newly ambiguous conversation',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'atz-claude-auto-model-'));
  const id=crypto.randomUUID(),path=join(directory,id+'.jsonl'),recent=[path];
  const selected={model:'Opus 5.5',modelId:'claude-opus-5-5',effort:'high' as const};
  try {
    writeFileSync(path,encode({type:'custom-title',customTitle:title,sessionId:id},assistant(id,'claude-sonnet-5-5','medium')));
    const binding=await createClaudeDesktopTurnBinder(()=>recent)(title,{effort:'high'});
    if(typeof binding==='string')throw Error(binding);
    expect(binding.modelPair?.('high')).toEqual({current:{model:'Sonnet 5.5',modelId:'claude-sonnet-5-5'},
      selected:{model:selected.model,modelId:selected.modelId}});
    const next=binding.mark(selected)!;
    expect(next()).toEqual({state:'awaiting-next-request'});
    const second=crypto.randomUUID(),twin=join(directory,second+'.jsonl');
    writeFileSync(twin,encode({type:'custom-title',customTitle:title,sessionId:second},assistant(second,'claude-sonnet-5-5','medium')));
    recent.push(twin);
    expect(binding.mark(selected)).toBeNull();
    appendFileSync(path,encode(human(id),assistant(id,'claude-sonnet-5-5','high')));
    expect(next()).toMatchObject({state:'observed',source:'claude-desktop-transcript',matches:false});
  }finally{rmSync(directory,{recursive:true,force:true});}
});

test('the desktop app\'s current request rows (origin.kind human, no clientPlatform) are the next request; a scheduled row is not',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'atz-claude-turn-origin-'));
  const id=crypto.randomUUID(),path=join(directory,id+'.jsonl');
  try {
    writeFileSync(path,encode({type:'custom-title',customTitle:title,sessionId:id},assistant(id,'claude-opus-5-5','xhigh')));
    const binding=await createClaudeDesktopTurnBinder(()=>[path])(title,chosen);
    if(typeof binding==='string')throw Error(binding);
    const next=binding.mark()!;
    const request=(extra:object)=>({...baseline(id),type:'user',uuid:crypto.randomUUID(),...extra});
    appendFileSync(path,encode(request({turnOrigin:'scheduled',clientPlatform:'desktop_app',origin:{kind:'task-notification'}}),assistant(id,'claude-sonnet-5-5','high')));
    expect(next()).toEqual({state:'awaiting-next-request'});
    appendFileSync(path,encode(request({turnOrigin:'human',origin:{kind:'human'}}),assistant(id,'claude-sonnet-5-5','high')));
    expect(next()).toMatchObject({state:'observed',source:'claude-desktop-transcript',matches:true});
  }finally{rmSync(directory,{recursive:true,force:true});}
});

test('a conversation idle past the newest 64 transcripts still binds through the app\'s record of its exact title',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'atz-claude-turn-titled-'));
  const id=crypto.randomUUID(),path=join(directory,id+'.jsonl');
  try {
    writeFileSync(path,encode({type:'custom-title',customTitle:title,sessionId:id},assistant(id,'claude-opus-5-5','high')));
    // 64 newer transcripts of other sessions push the conversation out of the recent window (2026-12-14: rank 618 on this Mac).
    const newer=Array.from({length:64},()=>{
      const other=crypto.randomUUID(),file=join(directory,other+'.jsonl');
      writeFileSync(file,encode({type:'custom-title',customTitle:'다른 대화',sessionId:other},assistant(other,'claude-opus-5-5','high')));
      return file;
    });
    const recent=()=>[...newer,path];
    expect(await createClaudeDesktopTurnBinder(recent)(title,chosen)).toBe('target-unconfirmed');
    const asked:string[]=[];
    const bind=createClaudeDesktopTurnBinder(recent,'claude-desktop',{titled:conversation=>{asked.push(conversation);return conversation===title?[path]:[];}});
    const binding=await bind(title,chosen);
    if(typeof binding==='string')throw Error(binding);
    expect(asked).toEqual([title]);
    expect(binding.starting).toMatchObject({model:'claude-opus-5-5',effort:'high'});
    expect(binding.modelPair?.('low')?.current.modelId).toBe('claude-opus-5-5');
    // A record is only a candidate: a path whose transcript carries another title never binds, and a failing source binds nothing extra.
    expect(await createClaudeDesktopTurnBinder(recent,'claude-desktop',{titled:()=>[newer[0]!]})(title,chosen)).toBe('target-unconfirmed');
    expect(await createClaudeDesktopTurnBinder(recent,'claude-desktop',{titled:()=>{throw Error('unreadable');}})(title,chosen)).toBe('target-unconfirmed');
    // The same path from both sources is one candidate, not an ambiguity.
    expect(typeof await createClaudeDesktopTurnBinder(()=>[path],'claude-desktop',{titled:()=>[path]})(title,chosen)).toBe('object');
  }finally{rmSync(directory,{recursive:true,force:true});}
});


test('Paseo accepts sdk-cli runtime evidence only from its own agent-to-session binding',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'atz-paseo-turn-'));
  const id=crypto.randomUUID(),path=join(directory,id+'.jsonl');
  const sdk=(row:object)=>({...row,entrypoint:'sdk-cli'});
  try {
    writeFileSync(path,encode({type:'custom-title',customTitle:'SDK session title',sessionId:id},sdk(assistant(id,'claude-sonnet-5-5','medium'))));
    expect(await createClaudeDesktopTurnBinder(()=>[path],'paseo')(title,chosen)).toBe('target-unconfirmed');
    const bind=createClaudeDesktopTurnBinder(()=>[],'paseo',{recordTitled:()=>[path],now:()=>Date.parse('2026-11-26T02:01:00Z')});
    expect(await bind(title,chosen)).toBe('target-unconfirmed');
    writeFileSync(path,encode(sdk(assistant(id,'claude-sonnet-5-5','medium'))));
    const bound=await bind(title,chosen);
    if(typeof bound==='string')throw Error(bound);
    expect(bound.modelPair).toBeUndefined();
    const next=bound.mark()!;
    appendFileSync(path,encode({...sdk(human(id)),turnOrigin:'sdk',toolUseResult:'fixture',timestamp:'2026-11-26T02:01:00.100Z'},sdk(assistant(id,'claude-sonnet-5-5','medium'))));
    expect(next()).toEqual({state:'awaiting-next-request'});
    // The SDK can flush the current request and its reply together after the native setting changed.
    appendFileSync(path,encode({...sdk(human(id)),turnOrigin:'sdk',timestamp:'2026-11-26T02:00:59Z'},
      {...sdk(assistant(id,'claude-sonnet-5-5','medium')),timestamp:'2026-11-26T02:01:01Z'}));
    expect(next()).toEqual({state:'awaiting-next-request'});
    appendFileSync(path,encode({...sdk(human(id)),turnOrigin:'sdk',timestamp:'2026-11-26T02:01:02Z'},
      {...sdk(assistant(id,'claude-sonnet-5-5','high')),timestamp:'2026-11-26T02:01:03Z'}));
    expect(next()).toMatchObject({state:'observed',source:'claude-paseo-transcript',matches:true,next:{effort:'high'}});
  }finally{rmSync(directory,{recursive:true,force:true});}
});


test('Paseo resolves an old Claude session directly and rejects missing or ambiguous transcripts',async()=>{
  const projects=mkdtempSync(join(tmpdir(),'atz-paseo-session-'));
  const project=join(projects,'first'),otherProject=join(projects,'second'),id=crypto.randomUUID();
  const path=join(project,id+'.jsonl'),twin=join(otherProject,id+'.jsonl');
  const row={title,provider:'claude',persistence:{provider:'claude',sessionId:id}};
  let agents=[row];
  const bind=createPaseoTurnBinder('/unused-fixture-daemon',projects,{readSessions:async()=>({complete:true,agents})});
  const start=encode({...assistant(id,'claude-sonnet-5-5','medium'),entrypoint:'sdk-cli'});
  try{
    mkdirSync(project);mkdirSync(otherProject);
    expect(await bind(title,chosen)).toBe('runtime-unavailable');
    writeFileSync(path,start);
    for(let i=0;i<513;i++)writeFileSync(join(project,crypto.randomUUID()+'.jsonl'),'{}\n');
    const binding=await bind(title,chosen);
    if(typeof binding==='string')throw Error(binding);
    expect(binding.starting).toMatchObject({model:'claude-sonnet-5-5',effort:'medium'});
    const read=binding.mark()!;
    writeFileSync(twin,start);
    expect(await bind(title,chosen)).toBe('target-unconfirmed');
    expect(binding.mark()).toBeNull();
    const requestAt=new Date(Date.now()+1).toISOString();
    appendFileSync(path,encode({...human(id),entrypoint:'sdk-cli',turnOrigin:'sdk',timestamp:requestAt},
      {...assistant(id,'claude-sonnet-5-5','high'),entrypoint:'sdk-cli',timestamp:requestAt}));
    expect(read()).toEqual({state:'unavailable',reason:'turn-context-unavailable'});
    rmSync(twin);
    symlinkSync(path,twin);
    expect(await bind(title,chosen)).toBe('runtime-unavailable');
    rmSync(twin);
    agents=[row,{...row,title:'same native session elsewhere'}];
    expect(await bind(title,chosen)).toBe('target-unconfirmed');
    agents=[{...row,persistence:{provider:'codex',sessionId:id}}];
    expect(await bind(title,chosen)).toBe('target-unconfirmed');
  }finally{rmSync(projects,{recursive:true,force:true});}
});
