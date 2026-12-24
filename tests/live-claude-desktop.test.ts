import {afterEach,expect,test} from 'bun:test';
import {appendFileSync,mkdirSync,mkdtempSync,renameSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {bindClaudeDesktopLiveTurn,claudeDesktopLiveOpenUrl,claudeDesktopLiveTranscriptPaths,readClaudeDesktopLiveSessions} from '../src/liveClaudeDesktop';
import {claudeProjectSlugCandidates} from '../src/sessionTranscript';

const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const uuid=(n:number)=>`a0000000-0000-4000-8000-${n.toString(16).padStart(12,'0')}`;
const local=(n:number)=>'local_'+uuid(n);
const desktopId=local(1),cliId=uuid(2),previous=uuid(3),input=uuid(4),reply=uuid(5),aux=uuid(6);
const text='프로젝트 상태를 정리해 줘';
const line=(row:Record<string,unknown>)=>JSON.stringify(row)+'\n';

function fixture(){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'live-claude-desktop-')));roots.push(root);
  const sessions=join(root,'claude-code-sessions'),workspace=join(root,'작업실'),projects=join(root,'projects');
  const [legacySlug,newSlug]=claudeProjectSlugCandidates(workspace);
  const logs=join(projects,newSlug!),legacyLogs=join(projects,legacySlug!);
  const account=join(sessions,uuid(9),uuid(10)),file=join(account,desktopId+'.json'),path=join(logs,cliId+'.jsonl');
  for(const dir of [account,workspace,logs])mkdirSync(dir,{recursive:true});
  const manifest={sessionId:desktopId,cliSessionId:cliId,cwd:workspace,title:'등록 프로젝트',model:'claude-sonnet-5-5',effort:'medium',isArchived:false,lastActivityAt:Date.now(),completedTurns:12,lastAssistantUuid:previous};
  const save=(overrides:Record<string,unknown>={},destination=file)=>writeFileSync(destination,JSON.stringify({...manifest,...overrides}));
  const base={sessionId:cliId,entrypoint:'claude-desktop',isSidechain:false,cwd:workspace};
  const assistant=(uuid:string,parentUuid:string,answer:string)=>({...base,type:'assistant',madeBy:'model',uuid,parentUuid,message:{stop_reason:'end_turn',content:[{type:'text',text:answer}]}});
  const user=(overrides:Record<string,unknown>={})=>({...base,type:'user',clientPlatform:'desktop_app',turnOrigin:'human',uuid:input,parentUuid:previous,message:{content:text},...overrides});
  const append=(...events:Record<string,unknown>[])=>appendFileSync(path,events.map(line).join(''));
  save();writeFileSync(path,line(assistant(previous,uuid(12),'이전 답변')));
  const target=readClaudeDesktopLiveSessions(sessions)[0]!;
  return {root,account,file,path,workspace,sessions,projects,legacyLogs,target,save,append,user,assistant,bind:()=>bindClaudeDesktopLiveTurn(sessions,target,[path],text)};
}

test('the installed manifest shape yields the two exact IDs, canonical project and existing-session link',()=>{
  const f=fixture(),alias=join(f.root,'path-alias');symlinkSync(f.workspace,alias);
  f.save({cwd:alias,title:' 등록 프로젝트 ',unrelated:'private metadata'});
  expect(readClaudeDesktopLiveSessions(f.sessions)).toEqual([f.target]);
  expect(claudeDesktopLiveOpenUrl(f.target)).toBe('claude://code/continue?session='+desktopId);
  expect(claudeDesktopLiveOpenUrl({sessionId:'last'})).toBeNull();
  expect(claudeDesktopLiveOpenUrl({sessionId:'session_providedByRemote'})).toBeNull();
  expect(claudeDesktopLiveOpenUrl({sessionId:desktopId+'#elsewhere'})).toBeNull();
  f.save({isArchived:true});expect(readClaudeDesktopLiveSessions(f.sessions)).toEqual([]);
  f.save({sessionId:local(13)});expect(readClaudeDesktopLiveSessions(f.sessions)).toEqual([]);
});

test('duplicate IDs or a symlink masquerading as a manifest cannot select an account or a transcript',()=>{
  const f=fixture(),other=join(f.sessions,uuid(20),uuid(21));mkdirSync(other,{recursive:true});
  const second=join(other,desktopId+'.json');f.save({},second);
  expect(readClaudeDesktopLiveSessions(f.sessions)).toEqual([]);
  rmSync(second);f.save({sessionId:local(22)},join(other,local(22)+'.json'));
  expect(readClaudeDesktopLiveSessions(f.sessions)).toEqual([]);
  rmSync(join(other,local(22)+'.json'));symlinkSync(f.file,second);
  expect(readClaudeDesktopLiveSessions(f.sessions)).toEqual([]);
});

test('the receipt requires new native human input, its descendant reply and the matching app completion',()=>{
  const f=fixture(),existingAttachment=uuid(31),newAttachment=uuid(32);
  f.append(f.user({type:'attachment',uuid:existingAttachment}));
  const turn=f.bind()!;
  expect(turn.read()).toEqual({accepted:false,completed:false,output:''});
  turn.beginSubmission?.();
  f.append(f.user({isSidechain:true}),f.user({isMeta:true}),
    f.user({type:'attachment',uuid:newAttachment,parentUuid:existingAttachment}),f.user({parentUuid:newAttachment}));
  expect(turn.read()).toEqual({accepted:true,completed:false,output:''});
  const attachment={...f.user(),type:'attachment',uuid:aux,parentUuid:input};
  f.append(attachment,f.assistant(reply,aux,'실제로 완료된 결과'));
  expect(turn.read()).toEqual({accepted:true,completed:false,output:''});
  f.save({lastAssistantUuid:reply,completedTurns:13});
  expect(turn.read()).toEqual({accepted:true,completed:true,output:'실제로 완료된 결과'});
});

test('runtime settings come from the exact completed assistant record, never the desktop manifest or a sibling turn',()=>{
  const f=fixture(),turn=f.bind()!;
  turn.beginSubmission?.();
  const different=f.assistant(uuid(24),previous,'다른 대화 줄기');
  const final=f.assistant(reply,input,'원래 요청의 결과');
  f.append(f.user(),{...different,effort:'low',message:{...different.message,model:'claude-haiku-5-5'}},
    {...final,perTurnEffort:'high',message:{...final.message,model:'claude-opus-5-5'}});
  f.save({lastAssistantUuid:reply,completedTurns:13,model:'claude-sonnet-5-5',effort:'medium'});
  expect(turn.read()).toEqual({accepted:true,completed:true,output:'원래 요청의 결과',configurationRuntime:{model:'claude-opus-5-5',effort:'high'}});
});

test.each(['same','other-model','conflicting-effort'] as const)('the Claude Desktop final reply can use only consistent effort on its own ancestor path (%s)',variant=>{
  const f=fixture(),turn=f.bind()!,branch=uuid(26),tool=uuid(27), toolResult=uuid(28), secondTool=uuid(29);
  turn.beginSubmission?.();
  const model='claude-opus-5-5',toolModel=variant==='other-model'?'claude-sonnet-5-5':model;
  const toolCall=f.assistant(tool,input,'tool'),other=f.assistant(branch,input,'sibling');
  const second=f.assistant(secondTool,toolResult,'second tool'),final=f.assistant(reply,secondTool,'원래 요청의 결과');
  f.append(f.user(),
    {...other,perTurnEffort:'low',message:{...other.message,model,stop_reason:'tool_use'}},
    {...toolCall,perTurnEffort:'high',message:{...toolCall.message,model:toolModel,stop_reason:'tool_use'}},
    f.user({type:'attachment',uuid:toolResult,parentUuid:tool}),
    {...second,...(variant==='conflicting-effort'?{perTurnEffort:'medium'}:{}),message:{...second.message,model,stop_reason:'tool_use'}},
    {...final,message:{...final.message,model}});
  f.save({lastAssistantUuid:reply,completedTurns:13});
  expect(turn.read()).toEqual({accepted:true,completed:true,output:'원래 요청의 결과',
    configurationRuntime:{model,...(variant==='same'?{effort:'high'}:{})}});
});

test('input with another provenance, a pending human turn or a changed manifest is not attributed to Live',()=>{
  const f=fixture(),turn=f.bind()!;
  turn.beginSubmission?.();
  f.append(f.user({clientPlatform:'cli',entrypoint:'cli'}));
  expect(turn.read()).toEqual({accepted:false,completed:false,output:''});
  f.append(f.user({message:{content:'다른 사용자 요청'}}),f.user());
  expect(turn.read()).toMatchObject({accepted:false,completed:false,unavailable:true});
  expect(f.bind()).toBeNull();
  const moved=fixture(),other=moved.bind()!;
  other.beginSubmission?.();
  moved.save({cliSessionId:uuid(23)});
  expect(other.read()).toMatchObject({accepted:false,completed:false,unavailable:true});
  const fork=fixture(),unrelated=fork.bind()!;
  unrelated.beginSubmission?.();
  fork.append(fork.user({parentUuid:uuid(99)}),fork.assistant(reply,input,'이전 대화에서 갈라진 답변'));
  fork.save({lastAssistantUuid:reply,completedTurns:13});
  expect(unrelated.read()).toMatchObject({accepted:false,completed:false,unavailable:true});
});

test('a same-text message written by another client before Send cannot become the Live receipt',()=>{
  const f=fixture(),turn=f.bind()!;
  f.append(f.user());
  expect(()=>turn.beginSubmission?.()).toThrow();
  expect(turn.read().accepted).toBe(false);
});

test('missing, duplicated and replaced transcript identities cannot produce receipts',()=>{
  const f=fixture();
  expect(bindClaudeDesktopLiveTurn(f.sessions,f.target,[],text)).toBeNull();
  expect(bindClaudeDesktopLiveTurn(f.sessions,f.target,[f.path,f.path],text)).toBeNull();
  const turn=f.bind()!;
  turn.beginSubmission?.();
  renameSync(f.path,f.path+'.old');writeFileSync(f.path,line(f.user()));
  expect(turn.read()).toMatchObject({accepted:false,completed:false,unavailable:true});
});

test('canonical project slug probes preserve collisions and refuse symlink folders and files',()=>{
  const f=fixture();
  expect(claudeDesktopLiveTranscriptPaths(f.projects,f.target)).toEqual([f.path]);
  expect(claudeDesktopLiveTranscriptPaths(f.projects,{...f.target,cliSessionId:'../elsewhere'})).toBeNull();
  mkdirSync(f.legacyLogs);
  const duplicate=join(f.legacyLogs,cliId+'.jsonl');
  writeFileSync(duplicate,line(f.assistant(previous,uuid(12),'이전 답변')));
  const collision=claudeDesktopLiveTranscriptPaths(f.projects,f.target);
  expect(collision).toEqual([duplicate,f.path]);
  expect(bindClaudeDesktopLiveTurn(f.sessions,f.target,collision!,text)).toBeNull();
  rmSync(duplicate);
  symlinkSync(f.path,duplicate);
  expect(claudeDesktopLiveTranscriptPaths(f.projects,f.target)).toBeNull();
  rmSync(f.legacyLogs,{recursive:true});
  symlinkSync(f.workspace,f.legacyLogs);
  expect(claudeDesktopLiveTranscriptPaths(f.projects,f.target)).toBeNull();
});
