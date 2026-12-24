import {appendFileSync,mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {afterEach,expect,test} from 'bun:test';
import {ComputerUseEffort} from '../src/computerUseEffort';
import {computerUseEffortStopsMemory} from '../src/computerUseEffortSwitch';
import {EFFORT_ATTENTION_CODES,EFFORT_ATTENTION_LABELS,EFFORT_ATTENTION_PERSON_LINES,effortAttentionSource} from '../src/computerUseEffortAttention';
import {DesktopEffortHostTrigger,HOST_TURN_DISCOVER_MS,HOST_TURN_FRESH_MS,HOST_TURN_NAME_WAIT_MS,claudeTranscriptTurnReader,codexDesktopTurnReader,hostRequestTier,hostTurnRequestId,
  type DesktopHostEffortTarget} from '../src/computerUseEffortHostTrigger';
import type {ComputerCallerHost} from '../src/computerUseCallerHost';
import type {BindCodexDesktopTurn} from '../src/computerUseEffortCodexTurn';
import {PASEO_RECHECK_MS,PASEO_UNREADABLE_TRIES,paseoAgentRecordReader,paseoSessionForTitle,paseoDesktopTurnPoller,type PaseoTurnDaemon} from '../src/computerUseEffortPaseoTurn';

// 앱 에포트 자동 조절 slice 2 (2026-12-13): AgentsToZ notices a request the person sent in a desktop app conversation, from
// the app's own records, classifies it locally and hands the tier to the existing helper path for the next request.
const CODEX='com.openai.codex',CLAUDE='com.anthropic.claudefordesktop',ORCA='com.stablyai.orca';
const SECRET='비밀문구-절대-저장-금지 deadlock race condition';
const T0=Date.parse('2026-12-13T01:00:00Z');
const dirs:string[]=[];
afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});

/** A Codex home with one Codex Desktop rollout per thread and the title index. */
function codexHome(){
  const home=mkdtempSync(join(tmpdir(),'host-trigger-codex-'));dirs.push(home);
  mkdirSync(join(home,'sessions','2026','12','13'),{recursive:true});
  const files:string[]=[];
  const line=(type:string,payload:Record<string,unknown>,at:number)=>JSON.stringify({timestamp:new Date(at).toISOString(),type,payload})+'\n';
  const thread=(id:string,title:string|null,options:{originator?:string;source?:unknown}={})=>{
    const path=join(home,'sessions','2026','12','13',`rollout-2026-12-13T01-00-00-${id}.jsonl`);
    writeFileSync(path,line('session_meta',{id,originator:options.originator??'Codex Desktop',model_provider:'openai',source:options.source??'vscode',thread_source:'user'},T0-3_600_000));
    files.unshift(path);
    if(title)appendFileSync(join(home,'session_index.jsonl'),JSON.stringify({id,thread_name:title,updated_at:'2026-12-13T00:00:00Z'})+'\n');
    return path;
  };
  const title=(id:string,name:string)=>appendFileSync(join(home,'session_index.jsonl'),JSON.stringify({id,thread_name:name,updated_at:'2026-12-13T00:00:01Z'})+'\n');
  /** One whole request: started, its words, its context, ended (complete or aborted). */
  const turn=(path:string,turnId:string,text:string,at:number,options:{trigger?:string;parent?:string|null;end?:'task_complete'|'turn_aborted'|null}={})=>{
    appendFileSync(path,line('event_msg',{type:'task_started',turn_id:turnId,turn_attribution:{turn_id:turnId,turn_trigger:options.trigger??'user',parent_turn_id:options.parent??null,initiating_agent_path:null}},at)
      +line('response_item',{type:'message',role:'user',content:[{type:'input_text',text}]},at)
      +line('turn_context',{turn_id:turnId,model:'gpt-6.2',effort:'medium'},at)
      +line('event_msg',{type:'item_completed',turn_id:turnId,item:{type:'UserMessage',content:[{type:'text',text}]}},at)
      +(options.end===null?'':line('event_msg',{type:options.end??'task_complete',turn_id:turnId},at+5_000)));
  };
  return {home,files,thread,title,turn,line};
}
function harness(reader:ReturnType<typeof codexDesktopTurnReader>){ // any DesktopTurnReader
  let now=T0,active=true;
  const queued:any[]=[],notes:any[]=[];
  const target:DesktopHostEffortTarget={active:()=>active,queue:input=>{queued.push(input);return {state:'queued'};},note:input=>{notes.push(input);}};
  const trigger=new DesktopEffortHostTrigger([reader],target,()=>now);
  return {trigger,queued,notes,advance:(ms:number)=>now+=ms,get now(){return now;},setActive:(on:boolean)=>active=on};
}
const id=(n:number)=>`0000000${n}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
const turnId=(n:number)=>`019b${String(n).padStart(4,'0')}-bbbb-7bbb-8bbb-bbbbbbbbbbbb`;

test('a request the person sent in Codex Desktop is handed over once it ended, once, with a turn-derived requestId and no text',async()=>{
  const c=codexHome(),path=c.thread(id(1),'데드락 조사');
  c.turn(path,turnId(1),'이전 요청: 오타 고쳐줘',T0-60_000);
  const h=harness(codexDesktopTurnReader(c.home,async()=>c.files.map(full=>({full}))));
  await h.trigger.scan();
  // The first read is the baseline: a request that ended before AgentsToZ began reading is not acted on.
  expect(h.queued).toEqual([]);
  h.advance(10_000);c.turn(path,turnId(2),SECRET,h.now);
  h.advance(6_000);await h.trigger.scan();
  expect(h.queued).toEqual([{requestId:hostTurnRequestId(CODEX,'데드락 조사',turnId(2)),bundleId:CODEX,conversation:'데드락 조사',level:'high'}]);
  expect(h.queued[0].requestId).toMatch(/^host_[a-f0-9]{32}$/);
  // The same request is never handed over again, also after the file is read afresh.
  h.advance(6_000);await h.trigger.scan();
  expect(h.queued).toHaveLength(1);
  expect(JSON.stringify([h.queued,h.notes])).not.toContain('비밀문구');
  // A plain request asks for medium; a running one is not handed over until it ends.
  c.turn(path,turnId(3),'README 문단을 다듬고 예시를 하나 추가해 줘',h.now+1_000,{end:null});
  h.advance(6_000);await h.trigger.scan();expect(h.queued).toHaveLength(1);
  appendFileSync(path,c.line('event_msg',{type:'task_complete',turn_id:turnId(3)},h.now));
  h.advance(5_000);await h.trigger.scan();
  expect(h.queued.at(-1)).toMatchObject({level:'medium',requestId:hostTurnRequestId(CODEX,'데드락 조사',turnId(3))});
});

// Real run v4351 (2026-12-13): a new Codex chat's first record was already ~300 KB when it was first seen (the app writes its
// tools and instructions before the request), so a tail read began after the request's start and the ended request was dropped.
test('a chat that appears after the baseline is read from its start, so a first request behind a large preamble still counts',async()=>{
  const c=codexHome();c.thread(id(1),'예전 대화');
  const h=harness(codexDesktopTurnReader(c.home,async()=>c.files.map(full=>({full}))));
  await h.trigger.scan();
  h.advance(10_000);
  const path=c.thread(id(2),'Fix sentence typo');
  c.turn(path,turnId(1),'Fix the typo in this sentence: "teh model picker opens on click"',h.now,{end:null});
  appendFileSync(path,c.line('response_item',{type:'message',role:'developer',content:[{type:'input_text',text:'x'.repeat(300*1024)}]},h.now));
  appendFileSync(path,c.line('event_msg',{type:'task_complete',turn_id:turnId(1)},h.now+1_000));
  h.advance(HOST_TURN_DISCOVER_MS);await h.trigger.scan();
  expect(h.queued).toEqual([{requestId:hostTurnRequestId(CODEX,'Fix sentence typo',turnId(1)),bundleId:CODEX,conversation:'Fix sentence typo',level:'low'}]);
});

test('only the person\'s own ended requests count: aborted, goal, delegated, slash commands and stale ones do not',async()=>{
  const c=codexHome(),path=c.thread(id(2),'정리');
  const h=harness(codexDesktopTurnReader(c.home,async()=>c.files.map(full=>({full}))));
  await h.trigger.scan();
  c.turn(path,turnId(10),'동시성 버그 분석',h.now+1_000,{end:'turn_aborted'});
  c.turn(path,turnId(11),'계속',h.now+2_000,{trigger:'goal'});
  c.turn(path,turnId(12),'보안 점검',h.now+3_000,{trigger:'delegation',parent:turnId(10)});
  c.turn(path,turnId(13),'/compact',h.now+4_000);
  h.advance(10_000);await h.trigger.scan();
  expect(h.queued).toEqual([]);
  // A request that ended long before this read (a gap) is passed over.
  c.turn(path,turnId(14),'동시성 버그 분석',h.now-HOST_TURN_FRESH_MS-60_000);
  h.advance(5_000);await h.trigger.scan();
  expect(h.queued).toEqual([]);
  expect(h.notes).toEqual([]);
});

test('the conversation name is taken only when proven: it waits for a new chat\'s title, then holds visibly instead of guessing',async()=>{
  const c=codexHome(),untitled=c.thread(id(3),null);
  const h=harness(codexDesktopTurnReader(c.home,async()=>c.files.map(full=>({full}))));
  await h.trigger.scan();
  c.turn(untitled,turnId(20),'동시성 데드락',h.now+1_000);
  h.advance(6_000);await h.trigger.scan();
  expect([h.queued,h.notes]).toEqual([[],[]]);
  // Codex names a new chat after its first reply: a title that appears while the request waits is used.
  c.title(id(3),'새 이름');
  h.advance(6_000);await h.trigger.scan();
  expect(h.queued).toEqual([{requestId:hostTurnRequestId(CODEX,'새 이름',turnId(20)),bundleId:CODEX,conversation:'새 이름',level:'high'}]);
  // Two threads with the same title: no guess, and after the wait one visible row (no name, no text).
  const twin=c.thread(id(4),'같은 이름');c.thread(id(5),'같은 이름');
  h.advance(HOST_TURN_DISCOVER_MS);await h.trigger.scan();
  c.turn(twin,turnId(21),SECRET,h.now+1_000);
  h.advance(6_000);await h.trigger.scan();
  expect(h.notes).toEqual([]);
  h.advance(HOST_TURN_NAME_WAIT_MS);await h.trigger.scan();
  expect(h.queued).toHaveLength(1);
  expect(h.notes).toEqual([{code:'conversation-unconfirmed',bundleId:CODEX}]);
  expect(JSON.stringify(h.notes)).not.toContain('비밀문구');
});

test('desktop auto off reads nothing and forgets everything; on again starts from a new baseline',async()=>{
  const c=codexHome(),path=c.thread(id(6),'끄고 켜기');
  let listed=0;
  const h=harness(codexDesktopTurnReader(c.home,async()=>{listed++;return c.files.map(full=>({full}));}));
  h.setActive(false);await h.trigger.scan();expect(listed).toBe(0);
  h.setActive(true);await h.trigger.scan();expect(listed).toBe(1);
  h.setActive(false);
  c.turn(path,turnId(30),'보안 취약점 점검',h.now+1_000);
  h.advance(20_000);await h.trigger.scan();
  h.setActive(true);await h.trigger.scan();
  // The request ended while auto was off: the new baseline does not act on it.
  expect(h.queued).toEqual([]);
  c.turn(path,turnId(31),'보안 취약점 점검',h.now+1_000);
  h.advance(6_000);await h.trigger.scan();
  expect(h.queued.map(q=>q.level)).toEqual(['high']);
});

test('another app\'s rollout and an internal thread are not followed; the tier comes from the person\'s words only',async()=>{
  const c=codexHome(),cli=c.thread(id(7),'CLI 대화',{originator:'codex_cli_rs'}),sub=c.thread(id(8),'하위 대화',{source:'subagent'});
  const h=harness(codexDesktopTurnReader(c.home,async()=>c.files.map(full=>({full}))));
  await h.trigger.scan();
  c.turn(cli,turnId(40),'동시성',h.now+1_000);c.turn(sub,turnId(41),'동시성',h.now+1_000);
  h.advance(6_000);await h.trigger.scan();
  expect(h.queued).toEqual([]);
  expect(hostRequestTier('오타 고쳐줘')).toBe('low');
  expect(hostRequestTier('/model')).toBeNull();
  expect(hostRequestTier('데드락 원인 분석')).toBe('high');
});

/** Claude Code transcripts as the Claude desktop app (or Orca) writes them, in one folder. */
function claudeTranscripts(){
  const dir=mkdtempSync(join(tmpdir(),'host-trigger-claude-'));dirs.push(dir);
  const files:string[]=[];
  const line=(row:Record<string,unknown>)=>JSON.stringify(row)+'\n';
  const at=(ms:number)=>new Date(ms).toISOString();
  const transcript=(sessionId:string,title:string|null)=>{
    const path=join(dir,sessionId+'.jsonl');files.unshift(path);
    writeFileSync(path,title?line({type:'custom-title',customTitle:title,sessionId}):'');
    return path;
  };
  /** A request and its reply. `shape`: the desktop app's row versions seen on this Mac, or Orca's SDK request. */
  const turn=(path:string,sessionId:string,text:string,ms:number,options:{front?:string;shape?:'v237'|'v284'|'orca'|'scheduled';stop?:string|null;sidechain?:boolean}={})=>{
    const front=options.front??'claude-desktop',shape=options.shape??'v284',base={sessionId,entrypoint:front,isSidechain:options.sidechain??false};
    const request=shape==='orca'?{turnOrigin:'sdk'}:shape==='v237'?{origin:{kind:'human'}}:shape==='scheduled'?{turnOrigin:'scheduled',clientPlatform:'desktop_app',origin:{kind:'task-notification'}}
      :{turnOrigin:'human',origin:{kind:'human'}};
    const uuid=crypto.randomUUID();
    appendFileSync(path,line({...base,type:'user',uuid,timestamp:at(ms),...request,message:{role:'user',content:text}})
      +line({...base,type:'assistant',uuid:crypto.randomUUID(),timestamp:at(ms+1_000),message:{model:'claude-opus-5-5',stop_reason:'tool_use',content:[{type:'tool_use'}]},perTurnEffort:'medium'})
      +line({...base,type:'user',uuid:crypto.randomUUID(),timestamp:at(ms+2_000),toolUseResult:{},message:{role:'user',content:[{type:'tool_result'}]}})
      +(options.stop===null?'':line({...base,type:'assistant',uuid:crypto.randomUUID(),timestamp:at(ms+3_000),message:{model:'claude-opus-5-5',stop_reason:options.stop??'end_turn',content:[{type:'text'}]},perTurnEffort:'medium'})));
    return uuid;
  };
  return {dir,files,transcript,turn,title:(path:string,sessionId:string,name:string)=>appendFileSync(path,line({type:'custom-title',customTitle:name,sessionId}))};
}
const sid=(n:number)=>`1111111${n}-cccc-4ccc-8ccc-cccccccccccc`;

test('a Claude desktop app request is handed over when its reply ended; both row versions count, tool turns and scheduled rows do not',async()=>{
  const c=claudeTranscripts(),path=c.transcript(sid(1),'코드 리뷰');
  c.turn(path,sid(1),'예전 요청',T0-60_000);
  const h=harness(claudeTranscriptTurnReader('claude-desktop',()=>c.files) as any);
  await h.trigger.scan();expect(h.queued).toEqual([]);
  // A reply still calling tools has not ended; the end_turn row ends it.
  const first=c.turn(path,sid(1),SECRET,h.now+1_000,{stop:null});
  h.advance(6_000);await h.trigger.scan();expect(h.queued).toEqual([]);
  appendFileSync(path,JSON.stringify({sessionId:sid(1),entrypoint:'claude-desktop',isSidechain:false,type:'assistant',uuid:crypto.randomUUID(),timestamp:new Date(h.now).toISOString(),message:{model:'claude-opus-5-5',stop_reason:'end_turn',content:[{type:'text'}]}})+'\n');
  h.advance(5_000);await h.trigger.scan();
  expect(h.queued).toEqual([{requestId:hostTurnRequestId(CLAUDE,'코드 리뷰',first),bundleId:CLAUDE,conversation:'코드 리뷰',level:'high'}]);
  // v2.1.237 rows carry only origin.kind; a scheduled task row and a sidechain are not the person's request.
  const old=c.turn(path,sid(1),'오타 고쳐줘',h.now+1_000,{shape:'v237'});
  h.advance(6_000);await h.trigger.scan();
  expect(h.queued.at(-1)).toMatchObject({level:'low',requestId:hostTurnRequestId(CLAUDE,'코드 리뷰',old)});
  c.turn(path,sid(1),'보안 점검',h.now+1_000,{shape:'scheduled'});
  c.turn(path,sid(1),'보안 점검',h.now+1_000,{sidechain:true});
  h.advance(6_000);await h.trigger.scan();
  expect(h.queued).toHaveLength(2);
  expect(JSON.stringify([h.queued,h.notes])).not.toContain('비밀문구');
});

test('a Claude title is proven only among transcripts of the same front: a CLI twin does not count, a desktop twin does',async()=>{
  const c=claudeTranscripts(),path=c.transcript(sid(2),'같은 제목'),cli=c.transcript(sid(3),'같은 제목');
  c.turn(cli,sid(3),'cli 대화',T0-60_000,{front:'cli'});
  const h=harness(claudeTranscriptTurnReader('claude-desktop',()=>c.files) as any);
  await h.trigger.scan();
  const asked=c.turn(path,sid(2),'동시성 버그',h.now+1_000);
  h.advance(6_000);await h.trigger.scan();
  expect(h.queued).toEqual([{requestId:hostTurnRequestId(CLAUDE,'같은 제목',asked),bundleId:CLAUDE,conversation:'같은 제목',level:'high'}]);
  const twin=c.transcript(sid(4),'같은 제목');c.turn(twin,sid(4),'예전',T0-60_000);
  h.advance(HOST_TURN_DISCOVER_MS);await h.trigger.scan();
  c.turn(path,sid(2),'오타 고쳐줘',h.now+1_000);
  h.advance(6_000);await h.trigger.scan();expect(h.notes).toEqual([]);
  h.advance(HOST_TURN_NAME_WAIT_MS);await h.trigger.scan();
  expect(h.queued).toHaveLength(1);
  expect(h.notes).toEqual([{code:'conversation-unconfirmed',bundleId:CLAUDE}]);
  // An untitled transcript waits for its title, which a later custom-title row brings.
  const fresh=c.transcript(sid(5),null);
  h.advance(HOST_TURN_DISCOVER_MS);await h.trigger.scan();
  const named=c.turn(fresh,sid(5),'리팩터링',h.now+1_000);
  h.advance(6_000);await h.trigger.scan();expect(h.queued).toHaveLength(1);
  c.title(fresh,sid(5),'리팩터링 대화');
  h.advance(5_000);await h.trigger.scan();
  expect(h.queued.at(-1)).toMatchObject({conversation:'리팩터링 대화',level:'medium',requestId:hostTurnRequestId(CLAUDE,'리팩터링 대화',named)});
});

test('an Orca structured Claude chat is seen by its own front but never named from its title; Orca needs the fence',async()=>{
  const c=claudeTranscripts(),orca=c.transcript(sid(6),'오르카 채팅'),desktop=c.transcript(sid(7),'오르카 채팅');
  c.turn(desktop,sid(7),'예전',T0-60_000);
  const h=harness(claudeTranscriptTurnReader('orca',()=>c.files) as any);
  await h.trigger.scan();
  const asked=c.turn(orca,sid(6),'마이그레이션 계획',h.now+1_000,{front:'orca',shape:'orca'});
  // A desktop-app request in the twin is not Orca's.
  c.turn(desktop,sid(7),'동시성',h.now+1_000);
  h.advance(6_000);await h.trigger.scan();
  // Review 2026-12-13 (finding 1): Orca's chats of one project share its name as their title, so even a title no other
  // transcript has is not proof of which chat is in front. The request waits, then is held visibly; nothing is queued.
  expect(h.queued).toEqual([]);
  h.advance(HOST_TURN_NAME_WAIT_MS);await h.trigger.scan();
  expect(h.notes).toEqual([{code:'conversation-unconfirmed',bundleId:ORCA}]);
  // Without the scope fence (which checks Orca's new-chat default) nothing is queued; with it the Claude CLI helper takes it.
  const bare=workflow();
  expect(bare.queue('high',asked,'오르카 채팅',ORCA)).toEqual({success:true,skipped:'scope-unconfirmed'});
  expect(bare.dispatched).toEqual([]);
  const fenced=workflow();fenced.effortHost.setScopeFence({take:()=>({takenAt:T0,globals:{},orca:{state:'unreadable',reason:'open-failed'}})});
  expect(fenced.queue('high',asked,'오르카 채팅',ORCA).helperJob).toMatchObject({bundleId:ORCA,helper:'claude',requested:'high'});
});

test('review N1: Orca chats sharing one title are never named, even when only one of them is among the followed transcripts',async()=>{
  const c=claudeTranscripts();
  // 22 Orca chats of one project share its name; only the active one is among the newest (followed) transcripts.
  const orca=[...Array(22)].map((_,i)=>{const n=`2222${String(i).padStart(4,'0')}-cccc-4ccc-8ccc-cccccccccccc`,path=c.transcript(n,'같은 프로젝트 이름');
    c.turn(path,n,'예전 요청',T0-3_600_000,{front:'orca',shape:'orca'});return {n,path};});
  const h=harness(claudeTranscriptTurnReader('orca',()=>[orca[0]!.path],()=>orca.map(o=>o.path)) as any);
  await h.trigger.scan();
  c.turn(orca[0]!.path,orca[0]!.n,'deadlock race condition 원인 분석',h.now+1_000,{front:'orca',shape:'orca'});
  h.advance(6_000);await h.trigger.scan();
  h.advance(HOST_TURN_NAME_WAIT_MS);await h.trigger.scan();
  expect(h.queued).toEqual([]);
  expect(h.notes).toEqual([{code:'conversation-unconfirmed',bundleId:ORCA}]);
});

test('review N1/N2: a Claude desktop name is proven against the whole session index, and a title row far from the end still counts',async()=>{
  const c=claudeTranscripts(),mine=c.transcript(sid(1),'주간 보고');c.turn(mine,sid(1),'예전',T0-3_600_000);
  // A twin outside the followed (newest) list whose title row lies more than 256 KB before its end (long tool output).
  const twin=c.transcript(sid(2),'주간 보고');c.turn(twin,sid(2),'예전',T0-3_600_000);
  for(let i=0;i<40;i++)appendFileSync(twin,JSON.stringify({sessionId:sid(2),entrypoint:'claude-desktop',isSidechain:false,type:'assistant',uuid:crypto.randomUUID(),
    timestamp:new Date(T0-3_600_000).toISOString(),message:{model:'claude-opus-5-5',stop_reason:'tool_use',content:[{type:'text',text:'x'.repeat(8000)}]}})+'\n');
  // A CLI transcript with the same title is another front and does not count.
  const cli=c.transcript(sid(3),'주간 보고');c.turn(cli,sid(3),'cli',T0-3_600_000,{front:'cli'});
  const h=harness(claudeTranscriptTurnReader('claude-desktop',()=>[mine],()=>[mine,cli,twin]) as any);
  await h.trigger.scan();
  c.turn(mine,sid(1),'deadlock race condition 원인 분석',h.now+1_000);
  h.advance(6_000);await h.trigger.scan();
  h.advance(HOST_TURN_NAME_WAIT_MS);await h.trigger.scan();
  expect(h.queued).toEqual([]);
  expect(h.notes).toEqual([{code:'conversation-unconfirmed',bundleId:CLAUDE}]);
  // Its own title row also lies far from the end of a long conversation: once the twin is renamed, the name is proven.
  for(let i=0;i<40;i++)appendFileSync(mine,JSON.stringify({sessionId:sid(1),entrypoint:'claude-desktop',isSidechain:false,type:'assistant',uuid:crypto.randomUUID(),
    timestamp:new Date(h.now).toISOString(),message:{model:'claude-opus-5-5',stop_reason:'tool_use',content:[{type:'text',text:'y'.repeat(8000)}]}})+'\n');
  c.title(twin,sid(2),'예전 보고');
  const asked=c.turn(mine,sid(1),'오타 하나만 고쳐줘',h.now+1_000);
  h.advance(6_000);await h.trigger.scan();
  expect(h.queued).toEqual([{requestId:hostTurnRequestId(CLAUDE,'주간 보고',asked),bundleId:CLAUDE,conversation:'주간 보고',level:'low'}]);
  // A transcript whose front cannot be read (its head is one long row without an entrypoint) is no proof either.
  const odd=join(c.dir,sid(4)+'.jsonl');
  writeFileSync(odd,JSON.stringify({type:'summary',summary:'z'.repeat(300*1024)})+'\n');
  const h2=harness(claudeTranscriptTurnReader('claude-desktop',()=>[mine],()=>[mine,odd]) as any);
  await h2.trigger.scan();
  c.turn(mine,sid(1),'오타 하나만 고쳐줘',h2.now+1_000);
  h2.advance(6_000);await h2.trigger.scan();
  h2.advance(HOST_TURN_NAME_WAIT_MS);await h2.trigger.scan();
  expect(h2.queued).toEqual([]);
  expect(h2.notes).toEqual([{code:'conversation-unconfirmed',bundleId:CLAUDE}]);
});

// The workflow side: the same helper path as a team member's.
const agentsToZ:ComputerCallerHost={state:'known',bundleIds:['com.intenet.agentstozbycs']};
function workflow(options:{modelAuto?:boolean;delivery?:'sent'|'unknown';front?:string;screenEffort?:string;enabled?:boolean;clickFails?:boolean;bind?:BindCodexDesktopTurn}={}){
  let now=T0,sequence=0,effort=options.screenEffort??'medium';
  const stops=computerUseEffortStopsMemory(),dispatched:any[]=[],calls:any[]=[];
  const effortHost=new ComputerUseEffort(()=>now,options.enabled??true,stops,options.bind,undefined,undefined,options.modelAuto===undefined?undefined:()=>options.modelAuto!);
  effortHost.setHelper({dispatch:async job=>{dispatched.push(job);return options.delivery??'sent';},unavailable:()=>null});
  const front=options.front??CODEX;
  const call=async(body:any):Promise<any>=>{calls.push(body);
    if(body.operation==='scope-status')return {success:true,grants:[{grant:'a'.repeat(64),epoch:1,scope:{kind:'desktop'},owner:'agent'}]};
    if(body.operation==='scope-observe')return {success:true,epoch:1,observationId:'observation_'+(++sequence),observation:{foreground:{bundleId:front},applications:[]},image:{data:'AAAA',mediaType:'image/jpeg',width:100,height:100}};
    if(body.operation==='scope-click'&&options.clickFails)return {success:false};
    return {success:true,receipt:{state:'confirmed',requestId:body.requestId}};
  };
  const help=(body:Record<string,unknown>)=>effortHost.agent('helper_1',body,call,agentsToZ);
  /** The AI inside the target app sends its own boundary (handed to a helper, like a host job). */
  const ask=(body:Record<string,unknown>)=>effortHost.agent('asker_1',body,call,{state:'known',bundleIds:[front]});
  const report=(taskId:string,seen:any,extra:Record<string,unknown>={})=>help({operation:'effort-report',taskId,observationId:seen.observationId,conversation:'데드락 조사',model:'GPT-6.2',effort,composerEmpty:true,pickerOpen:false,finish:false,...extra});
  const queue=(level:'low'|'medium'|'high'='high',turn=turnId(1),conversation='데드락 조사',bundleId=CODEX)=>effortHost.queueHostBoundary({requestId:hostTurnRequestId(bundleId,conversation,turn),bundleId,conversation,level});
  return {effortHost,dispatched,calls,stops,help,ask,report,queue,advance:(ms:number)=>now+=ms};
}
const settle=()=>new Promise(resolve=>setTimeout(resolve,0));

test('the same turn makes one helper job; an unknown delivery is never resent; each conversation keeps its own waiting job',async()=>{
  const w=workflow({delivery:'unknown'});
  const first=w.queue('high');const again=w.queue('high');
  await settle();
  expect(first.helperJob).toMatchObject({bundleId:CODEX,conversation:'데드락 조사',requested:'high',phase:'implementation',helper:'claude'});
  expect(again.helperJob.jobId).toBe(first.helperJob.jobId);
  expect(w.dispatched).toHaveLength(1);
  // The delivery outcome is unknown: recorded under host, never sent again.
  expect(w.effortHost.attention()).toEqual([expect.objectContaining({code:'delivery-unknown',source:'host',bundleId:CODEX,conversation:'데드락 조사'})]);
  w.queue('high');await settle();
  expect(w.dispatched).toHaveLength(1);
  // A request in another conversation does not replace this one's job.
  const other=w.queue('medium',turnId(2),'다른 대화');
  expect(other.helperJob.jobId).not.toBe(first.helperJob.jobId);
  expect(w.effortHost.helperJobs().find(j=>j.jobId===first.helperJob.jobId)?.state).not.toBe('superseded');
  expect(effortAttentionSource('host:'+CODEX+':abc')).toBe('host');
});

test('a conversation the person changed by hand, the switch off and a bad request make no job',()=>{
  const off=workflow({enabled:false});
  expect(()=>off.queue()).toThrow();expect(off.effortHost.attention()[0]).toMatchObject({code:'switch-off',source:'host'});
  const w=workflow();
  expect(()=>w.effortHost.queueHostBoundary({requestId:'host_x',bundleId:CODEX,conversation:'대화',level:'high'})).toThrow();
  expect(()=>w.effortHost.queueHostBoundary({requestId:hostTurnRequestId(CODEX,'대화','t'),bundleId:CODEX,conversation:'대화',level:'xhigh' as any})).toThrow();
  expect(w.dispatched).toEqual([]);
  const stopped=new ComputerUseEffort(()=>T0,true,(()=>{const s=computerUseEffortStopsMemory();s.write([{bundleId:CODEX,conversation:'데드락 조사',at:T0}]);return s;})());
  stopped.setHelper({dispatch:async()=>'sent',unavailable:()=>null});
  expect(()=>stopped.queueHostBoundary({requestId:hostTurnRequestId(CODEX,'데드락 조사','t1'),bundleId:CODEX,conversation:'데드락 조사',level:'high'})).toThrow();
  expect(stopped.attention()[0]).toMatchObject({code:'manual-stop',source:'host'});
  expect(stopped.helperJobs()).toEqual([]);
});

test('model auto off changes only the effort; on, Codex and Claude may use the automatic pair, other apps never',async()=>{
  const claimGuidance=async(w:ReturnType<typeof workflow>)=>{const job=w.effortHost.helperJobs().at(-1)!;await settle();
    return String((await w.help({operation:'effort-claim',jobId:job.jobId})).guidance);};
  const off=workflow({modelAuto:false});
  off.queue('high');
  expect(off.effortHost.helperJobs()[0]).not.toHaveProperty('selection');
  expect(await claimGuidance(off)).not.toContain('task.selection');
  const on=workflow({modelAuto:true});
  on.queue('high');
  expect(on.effortHost.helperJobs()[0]!.requested).toBe('high');
  expect(await claimGuidance(on)).toContain('task.selection');
  const hermes=workflow({modelAuto:true,front:'com.nousresearch.hermes'});
  hermes.queue('high',turnId(1),'헤르메스','com.nousresearch.hermes');
  expect(hermes.effortHost.helperJobs()[0]).toMatchObject({requested:'high',helper:'claude'});
  expect(await claimGuidance(hermes)).not.toContain('task.selection');
});

test('review #2: the request that just ended decides the next one, so a low one never drops it below medium and high comes back down',async()=>{
  const w=workflow();
  // 「오타 하나만 고쳐줘」 is low, but the next request may be hard: the host path never sets the picker below medium.
  const low=w.queue('low',turnId(1));await settle();
  expect(low.helperJob).toMatchObject({requested:'medium'});
  // A hard request, then an ordinary one: the ordinary one brings the conversation back to medium (no keeping-high).
  const high=w.queue('high',turnId(2));await settle();
  expect(high.helperJob).toMatchObject({requested:'high'});
  const job=w.effortHost.helperJobs().find(j=>j.jobId===high.helperJob.jobId)!;
  const seen=await w.help({operation:'effort-claim',jobId:job.jobId});
  await w.report(job.jobId,seen,{running:false,effort:'high'});
  await w.report(job.jobId,await w.help({operation:'effort-observe',taskId:job.jobId}),{running:false,effort:'high',finish:true});
  expect(w.effortHost.helperJobs().find(j=>j.jobId===job.jobId)?.state).toBe('done');
  const back=w.queue('medium',turnId(3));
  expect(back.skipped).toBeUndefined();
  expect(back.helperJob).toMatchObject({requested:'medium'});
});

// Real run v4355 (2026-12-13 22:28): a turn ran at high, the host job then set the conversation back to medium and confirmed it,
// and an AI's automatic boundary before the next turn was held configuration-changed, because the screen (medium) was compared
// only with the last turn's runtime effort (high). AgentsToZ's own confirmed change since that turn is not someone else's.
test('the automatic pair accepts a picker AgentsToZ itself confirmed after the last turn; any other difference is still held',async()=>{
  const ASTRA={model:'GPT-6.2 Astra',modelId:'gpt-6.2-astra'},SOL={model:'GPT-6.2 Sol',modelId:'gpt-6.2-sol'};
  const bind:BindCodexDesktopTurn=async()=>({starting:{turnId:'ran-high',model:'gpt-6.2-astra',effort:'high',observedAt:T0-60_000},
    modelPair:(tier:string)=>({current:ASTRA,selected:tier==='low'?SOL:ASTRA}),mark:()=>()=>({state:'awaiting-next-request'})}) as any;
  const direct={state:'known',bundleIds:['sh.paseo.desktop']} as ComputerCallerHost;
  const ask=async(w:ReturnType<typeof workflow>,requestId:string)=>{
    const seen=await w.effortHost.agent('direct_1',{operation:'effort-boundary',requestId,phase:'implementation',bundleId:CODEX,conversation:'데드락 조사',
      automaticModel:true,context:'Next request: fix a typo in one sentence and reply with only the corrected sentence.'},async(body:any)=>{
        if(body.operation==='scope-status')return {success:true,grants:[{grant:'a'.repeat(64),epoch:1,scope:{kind:'desktop'},owner:'agent'}]};
        if(body.operation==='scope-observe')return {success:true,epoch:1,observationId:'direct_observation',observation:{foreground:{bundleId:CODEX},applications:[]},image:{data:'AAAA',mediaType:'image/jpeg',width:100,height:100}};
        return {success:true,receipt:{state:'confirmed',requestId:body.requestId}};},direct);
    return w.effortHost.agent('direct_1',{operation:'effort-report',taskId:requestId,observationId:seen.observationId,conversation:'데드락 조사',
      model:'GPT-6.2 Astra',effort:'medium',composerEmpty:true,pickerOpen:false,finish:false},async(body:any)=>{
        if(body.operation==='scope-status')return {success:true,grants:[{grant:'a'.repeat(64),epoch:1,scope:{kind:'desktop'},owner:'agent'}]};
        return {success:true,observationId:'x',observation:{foreground:{bundleId:CODEX}}};},direct);
  };
  // Nothing of AgentsToZ's since the turn that ran high: medium on screen is a change it cannot account for.
  const bare=workflow({modelAuto:true,bind});
  expect((await ask(bare,'direct_bare_1')).task).toMatchObject({state:'held',reason:'configuration-changed'});
  // The host job brought it back to medium and confirmed it on the screen: the automatic pair goes on from there.
  const w=workflow({modelAuto:true,bind});
  const {helperJob}=w.queue('medium',turnId(2));await settle();
  const seen=await w.help({operation:'effort-claim',jobId:helperJob.jobId});
  await w.report(helperJob.jobId,seen,{running:false,model:'GPT-6.2 Astra',effort:'medium'});
  await w.report(helperJob.jobId,await w.help({operation:'effort-observe',taskId:helperJob.jobId}),{running:false,model:'GPT-6.2 Astra',effort:'medium',finish:true});
  expect(w.effortHost.helperJobs().find(j=>j.jobId===helperJob.jobId)?.state).toBe('done');
  w.advance(5_000);
  const next=await ask(w,'direct_after_1');
  expect(next.task).not.toMatchObject({reason:'configuration-changed'});
  expect(next.task.selection).toMatchObject({modelId:'gpt-6.2-sol',effort:'low'});
});

// Real run v4408 (2026-12-14): an AI's own direct phase set Claude Desktop's Opus 5.5 from high to medium and confirmed it; its
// next automatic boundary, before any Claude turn, was held configuration-changed because only helper jobs counted as AgentsToZ's.
test('the automatic pair also accepts a picker the agent\'s own direct phase confirmed after the last turn',async()=>{
  const ASTRA={model:'GPT-6.2 Astra',modelId:'gpt-6.2-astra'},SOL={model:'GPT-6.2 Sol',modelId:'gpt-6.2-sol'};
  const bind:BindCodexDesktopTurn=async()=>({starting:{turnId:'ran-high',model:'gpt-6.2-astra',effort:'high',observedAt:T0-60_000},
    modelPair:(tier:string)=>({current:ASTRA,selected:tier==='low'?SOL:ASTRA}),mark:()=>()=>({state:'awaiting-next-request'})}) as any;
  const direct={state:'known',bundleIds:['sh.paseo.desktop']} as ComputerCallerHost;
  const native=async(body:any)=>{
    if(body.operation==='scope-status')return {success:true,grants:[{grant:'a'.repeat(64),epoch:1,scope:{kind:'desktop'},owner:'agent'}]};
    if(body.operation==='scope-observe')return {success:true,epoch:1,observationId:'direct_observation_'+Math.random(),observation:{foreground:{bundleId:CODEX},applications:[]},image:{data:'AAAA',mediaType:'image/jpeg',width:100,height:100}};
    return {success:true,receipt:{state:'confirmed',requestId:body.requestId}};
  };
  const w=workflow({modelAuto:true,bind});
  const call=(input:Record<string,unknown>)=>w.effortHost.agent('direct_1',input as any,native,direct);
  const screen=(effort:string,finish:boolean)=>({conversation:'데드락 조사',model:'GPT-6.2 Astra',effort,composerEmpty:true,pickerOpen:false,finish});
  // The agent's own phase: medium asked, the screen read high, then medium, finished.
  const phase=await call({operation:'effort-boundary',requestId:'direct_phase_1',phase:'verification',bundleId:CODEX,conversation:'데드락 조사',context:'검증'});
  expect(phase.task).toMatchObject({requested:'medium'});
  await call({operation:'effort-report',taskId:'direct_phase_1',observationId:phase.observationId,...screen('high',false)});
  const before=await call({operation:'effort-observe',taskId:'direct_phase_1'});
  await call({operation:'effort-report',taskId:'direct_phase_1',observationId:before.observationId,...screen('high',false)});
  const pressed=await call({operation:'effort-action',taskId:'direct_phase_1',selectionAction:'select-effort',option:{effort:'Medium'},
    action:{operation:'click',requestId:'direct_click_1',observationId:before.observationId,displayId:'display_fixture',x:10,y:10,button:'left',clickCount:1,axOnly:true}});
  const again=await call({operation:'effort-observe',taskId:'direct_phase_1'});
  const done=await call({operation:'effort-report',taskId:'direct_phase_1',observationId:again.observationId,...screen('medium',true)});
  expect(done.task).toMatchObject({state:'screen-observed'});
  w.advance(5_000);
  const auto=await call({operation:'effort-boundary',requestId:'direct_auto_1',phase:'handoff',bundleId:CODEX,conversation:'데드락 조사',
    automaticModel:true,context:'Next request: reverse one word, nothing else.'});
  const next=await call({operation:'effort-report',taskId:'direct_auto_1',observationId:auto.observationId,...screen('medium',false)});
  expect(next.task).not.toMatchObject({reason:'configuration-changed'});
  expect(next.task.selection).toMatchObject({modelId:'gpt-6.2-sol',effort:'low'});
});

test('review #3: a host job held at the report (another conversation, text in the composer) or left unknown reaches the ledger',async()=>{
  const held=async(extra:Record<string,unknown>)=>{
    const w=workflow();const {helperJob}=w.queue('high');await settle();
    const seen=await w.help({operation:'effort-claim',jobId:helperJob.jobId});
    const r=await w.report(helperJob.jobId,seen,{running:false,...extra});
    return {r,ledger:w.effortHost.attention(),job:w.effortHost.helperJobs().at(-1)};
  };
  const other=await held({conversation:'다른 대화'});
  expect(other.r.task).toMatchObject({state:'held',reason:'target-changed'});
  expect(other.ledger).toEqual([expect.objectContaining({code:'target-changed',source:'host',bundleId:CODEX,conversation:'데드락 조사'})]);
  const typing=await held({composerEmpty:false});
  expect(typing.r.task).toMatchObject({state:'held',reason:'input-in-use'});
  expect(typing.ledger).toEqual([expect.objectContaining({code:'input-in-use',source:'host',conversation:'데드락 조사'})]);
  // An input whose result is not known: noted once as unknown, never pressed again.
  const w=workflow({clickFails:true});const {helperJob}=w.queue('high');await settle();
  const seen=await w.help({operation:'effort-claim',jobId:helperJob.jobId});
  await w.report(helperJob.jobId,seen,{running:false});
  const clicked=await w.help({operation:'effort-action',taskId:helperJob.jobId,action:{operation:'click',requestId:'action_unknown_1',observationId:seen.observationId,displayId:'display_fixture',x:10,y:10,button:'left',clickCount:1,axOnly:true}});
  expect(clicked.task).toMatchObject({state:'unknown'});
  expect(w.effortHost.attention()).toEqual([expect.objectContaining({code:'action-unknown',source:'host',count:1})]);
  expect(w.calls.filter(c=>c.operation==='scope-click')).toHaveLength(1);
  for(const code of ['input-in-use','target-changed','action-unknown'] as const){
    expect(EFFORT_ATTENTION_LABELS[code].length).toBeGreaterThan(0);expect(EFFORT_ATTENTION_PERSON_LINES[code].length).toBeGreaterThan(0);
  }
});

test('review #4: while the AI in that conversation sent its own boundary, AgentsToZ does not add a second job for it',async()=>{
  const w=workflow();
  const ai=await w.ask({operation:'effort-boundary',requestId:'phase_0001',phase:'planning',context:'설계',bundleId:CODEX,conversation:'데드락 조사'});
  await settle();
  expect(ai.helperJob).toMatchObject({requested:'high'});
  const host=w.queue('medium',turnId(1));
  expect(host).toEqual({success:true,skipped:'ai-boundary-active'});
  expect(w.effortHost.helperJobs()).toHaveLength(1);
  // Another conversation is not affected, and ten minutes later the host follows the person's requests again.
  expect(w.queue('medium',turnId(2),'다른 대화').helperJob).toMatchObject({conversation:'다른 대화'});
  w.advance(10*60_000+1);
  expect(w.queue('medium',turnId(3)).helperJob).toMatchObject({conversation:'데드락 조사',requested:'medium'});
});

test('review #5: a conversation whose app stays behind is not handed to the helper again every turn; the row counts instead',async()=>{
  const w=workflow({front:'com.apple.Safari'});
  const first=w.queue('medium',turnId(1));await settle();
  const seen=await w.help({operation:'effort-claim',jobId:first.helperJob.jobId});
  expect(seen.task).toMatchObject({state:'held',reason:'target-not-front'});
  for(let n=2;n<=4;n++){const again=w.queue('medium',turnId(n));expect(again.skipped).toBe('still-held');await settle();}
  expect(w.dispatched).toHaveLength(1);
  expect(w.effortHost.attention()).toEqual([expect.objectContaining({code:'target-not-front',source:'host',count:4})]);
  // A different tier, or ten minutes later, is looked at again.
  expect(w.queue('high',turnId(5)).helperJob).toMatchObject({requested:'high'});
  await settle();expect(w.dispatched).toHaveLength(2);
});

test('a conversation held behind is handed to the helper again once its app is in front when the next request ends',async()=>{
  const w=workflow({front:'com.apple.Safari'});
  const first=w.queue('medium',turnId(1));await settle();
  const seen=await w.help({operation:'effort-claim',jobId:first.helperJob.jobId});
  expect(seen.task).toMatchObject({state:'held',reason:'target-not-front'});
  const conversation='데드락 조사',ask=(n:number,targetFront?:boolean)=>w.effortHost.queueHostBoundary({requestId:hostTurnRequestId(CODEX,conversation,turnId(n)),bundleId:CODEX,conversation,level:'medium',...(targetFront===undefined?{}:{targetFront})});
  // Still behind (or unread): the row counts, no helper is woken.
  expect(ask(2,false).skipped).toBe('still-held');
  expect(ask(3).skipped).toBe('still-held');
  await settle();expect(w.dispatched).toHaveLength(1);
  // In front again: a new job (2026-12-13 v4337 real run — a test app had been in front for a moment).
  const again=ask(4,true);
  expect(again.skipped).toBeUndefined();
  expect(again.helperJob).toMatchObject({requested:'medium',conversation});
  await settle();expect(w.dispatched).toHaveLength(2);
});

test('the helper changes nothing while the conversation runs, and must say whether it runs',async()=>{
  const w=workflow();
  const {helperJob}=w.queue('high');await settle();
  const seen=await w.help({operation:'effort-claim',jobId:helperJob.jobId});
  expect(String(seen.guidance)).toContain('no AI asked for it');
  await expect(w.report(helperJob.jobId,seen)).rejects.toThrow('running');
  const held=await w.report(helperJob.jobId,seen,{running:true});
  expect(held.task).toMatchObject({state:'held',reason:'conversation-running',actions:0});
  expect(w.calls.filter(c=>c.operation==='scope-click')).toEqual([]);
  expect(w.effortHost.attention().at(-1)).toMatchObject({code:'conversation-running',source:'host',bundleId:CODEX,conversation:'데드락 조사'});
  expect(w.effortHost.helperJobs().at(-1)).toMatchObject({state:'held',reason:'conversation-running'});
});

test('effort-only keeps a person\'s xhigh or max, and an idle conversation goes on to the picker',async()=>{
  const w=workflow({modelAuto:false,screenEffort:'xhigh'});
  const {helperJob}=w.queue('high');await settle();
  const seen=await w.help({operation:'effort-claim',jobId:helperJob.jobId});
  const kept=await w.report(helperJob.jobId,seen,{running:false});
  expect(kept.task).toMatchObject({state:'held',reason:'preserved-current'});
  const idle=workflow({modelAuto:false});
  const job=idle.queue('high').helperJob;await settle();
  const look=await idle.help({operation:'effort-claim',jobId:job.jobId});
  const next=await idle.report(job.jobId,look,{running:false});
  expect(next.success).toBe(true);
  expect(idle.effortHost.helperJobs().at(-1)).toMatchObject({state:'claimed'});
  expect(idle.effortHost.attention()).toEqual([]);
});

test('the new ledger codes have a label and a person line; the trigger itself keeps no request text',()=>{
  for(const code of ['conversation-unconfirmed','conversation-running','host-access-needed','record-unreadable'] as const){
    expect(EFFORT_ATTENTION_CODES).toContain(code);
    expect(EFFORT_ATTENTION_LABELS[code].length).toBeGreaterThan(0);
    expect(EFFORT_ATTENTION_PERSON_LINES[code].length).toBeGreaterThan(0);
  }
});

test('through the runtime: off reads nothing, a closed Control or no standing allowance is recorded under host',async()=>{
  const {ComputerUseRuntime}=await import('../src/computerUseRuntime');
  const {ComputerUseRecovery}=await import('../src/computerUseRecovery');
  const {computerUseEffortSwitchMemory}=await import('../src/computerUseEffortSwitch');
  const input={requestId:hostTurnRequestId(CODEX,'대화','t1'),bundleId:CODEX,conversation:'대화',level:'high' as const};
  const helper={dispatch:async()=>'sent' as const,unavailable:()=>null,ensure:async()=>{},stop:async()=>{},status:()=>[]};
  const recovery=new ComputerUseRecovery(':memory:');
  const noControl=new ComputerUseRuntime({available:false,dispose(){},async request(){return {success:false};}} as any,recovery,{platform:'darwin',effortSwitch:computerUseEffortSwitchMemory()});
  noControl.setEffortHelper(helper);
  const native:string[]=[];
  const linked=new ComputerUseRuntime({available:true,dispose(){},retire(){},async request(body:any):Promise<any>{native.push(body.operation);return {success:true};}},recovery,{platform:'darwin',effortSwitch:computerUseEffortSwitchMemory()});
  linked.setEffortHelper(helper);
  try{
    expect(noControl.hostDesktopEffortActive()).toBe(true);
    expect(await noControl.queueHostDesktopEffort(input)).toMatchObject({state:'held',reason:'control-unavailable'});
    expect(await linked.queueHostDesktopEffort(input)).toMatchObject({state:'held',reason:'access-off'});
    const status=await linked.manage({operation:'effort-status'}) as any;
    expect(status.attention.at(-1)).toMatchObject({code:'access-off',source:'host',bundleId:CODEX,conversation:'대화'});
    // Nothing reached Control and no job was made.
    expect(native.filter(o=>/observe|click|capture|request-access/.test(o))).toEqual([]);
    expect(status.helperJobs).toEqual([]);
    await linked.manage({operation:'effort-switch',enabled:false,expectedRevision:status.automatic.revision});
    expect(linked.hostDesktopEffortActive()).toBe(false);
    expect(await linked.queueHostDesktopEffort(input)).toEqual({state:'skipped',reason:'not-auto'});
  }finally{noControl.dispose();linked.dispose();recovery.close();}
});

test('review #6: the host path reads Control\'s standing allowance afresh, like an AI\'s boundary, before deciding it is off',async()=>{
  const {ComputerUseRuntime}=await import('../src/computerUseRuntime');
  const {ComputerUseRecovery}=await import('../src/computerUseRecovery');
  const {computerUseEffortSwitchMemory}=await import('../src/computerUseEffortSwitch');
  const {COMPUTER_USE_SCOPE_OPERATIONS}=await import('../src/computerUseScopeProtocol');
  const input={requestId:hostTurnRequestId(CODEX,'대화','t1'),bundleId:CODEX,conversation:'대화',level:'high' as const};
  const dispatched:any[]=[];
  const helper={dispatch:async(job:any)=>{dispatched.push(job);return 'sent' as const;},unavailable:()=>null,ensure:async()=>{},stop:async()=>{},status:()=>[]};
  const recovery=new ComputerUseRecovery(':memory:');
  let standing=false;
  // The person turns on Control's standing allowance after AgentsToZ started; no AI has asked for anything since.
  const runtime=new ComputerUseRuntime({available:true,dispose(){},retire(){},async request(body:any):Promise<any>{
    if(body.operation==='scope-status')return {success:true,scopeProtocolVersion:2,operations:[...COMPUTER_USE_SCOPE_OPERATIONS],accessibility:true,screenRecording:true,secureInput:false,
      owner:{pid:912,start:'100001'},...(standing?{standing:{scope:{kind:'desktop'},since:Date.now()-1},standingScopes:['desktop','application']}:{})};
    return {success:true};}},recovery,{platform:'darwin',effortSwitch:computerUseEffortSwitchMemory()});
  runtime.setEffortHelper(helper);
  try{
    expect(await runtime.queueHostDesktopEffort(input)).toMatchObject({state:'held',reason:'access-off'});
    standing=true;
    expect(await runtime.queueHostDesktopEffort({...input,requestId:hostTurnRequestId(CODEX,'대화','t2')})).toMatchObject({state:'queued'});
  }finally{runtime.dispose();recovery.close();}
});

// Real run 2026-12-13 (v4322, 1호): Control's standing allowance dated from 2026-11-07 and advertised the whole Mac only
// (`standingScopes:["desktop"]` at 06:19:15Z and 06:19:24Z). The host gate wanted an allowance that also covers single apps, so
// a routine Codex Desktop turn at 06:20:08Z was held 「앱 상시 허용 없음」 and no helper got a job — on every turn since the host
// path shipped. Replayed here with the sidecar's own wiring: the trigger, the runtime created later, the real helper pool.
test('a whole-Mac-only standing allowance lets a host turn reach the helper; a paused one or the person\'s switch alone does not',async()=>{
  const {EffortHelperPool}=await import('../src/computerUseEffortHelperPool');
  const {ComputerUseRuntime}=await import('../src/computerUseRuntime');
  const {ComputerUseRecovery}=await import('../src/computerUseRecovery');
  const {computerUseEffortSwitchMemory}=await import('../src/computerUseEffortSwitch');
  const {computerUseAccessSwitchMemory}=await import('../src/computerUseAccessSwitch');
  const {COMPUTER_USE_SCOPE_OPERATIONS}=await import('../src/computerUseScopeProtocol');
  const replay=async(control:{standing:boolean;paused?:boolean;personSwitch?:boolean})=>{
    let now=Date.parse('2026-12-13T06:18:55Z');
    const c=codexHome(),path=c.thread(id(9),'Explain token reuse attacks');
    c.turn(path,turnId(1),'Explain token reuse attacks in detail',now-18*60_000);
    let runtime:InstanceType<typeof ComputerUseRuntime>|null=null;
    const recovery=new ComputerUseRecovery(':memory:'),typed:string[]=[],results:any[]=[];
    const channel={available:true,dispose(){},retire(){},async request(body:any):Promise<any>{
      if(body.operation==='scope-status')return {success:true,scopeProtocolVersion:2,operations:[...COMPUTER_USE_SCOPE_OPERATIONS],accessibility:true,screenRecording:true,secureInput:false,
        owner:{pid:912,start:'100001'},...(control.standing?{standing:{scope:{kind:'desktop'},since:Date.parse('2026-11-07T10:56:51Z')},standingScopes:['desktop']}:{}),
        ...(control.paused?{standingPausedUntil:now+600_000}:{})};
      return {success:true};}};
    const pool=new EffortHelperPool({ready:()=>runtime!.effortHelperReady(),ops:()=>'ops_1',start:async agent=>'helper_'+agent,running:()=>true,
      awaitsAnswer:async()=>false,send:async(_id,text)=>{typed.push(text);},close:async()=>{},id:()=>crypto.randomUUID(),now:()=>now,sleep:async()=>{}});
    // As api-server.ts: the runtime is made on first use; until then the trigger reads nothing.
    const create=()=>{if(!runtime){runtime=new ComputerUseRuntime(channel as any,recovery,{platform:'darwin',now:()=>now,effortSwitch:computerUseEffortSwitchMemory(),
      accessSwitch:computerUseAccessSwitchMemory(control.personSwitch===true),modelAuto:()=>true});runtime.setEffortHelper(pool as any);}return runtime;};
    const trigger=new DesktopEffortHostTrigger([codexDesktopTurnReader(c.home,async()=>c.files.map(full=>({full})))],{
      active:()=>!!runtime&&runtime.hostDesktopEffortActive(),
      queue:input=>{const p=create().queueHostDesktopEffort(input);void p.then(r=>results.push(r));return p;},note:()=>{}},()=>now);
    try{
      for(let s=0;s<30;s+=5){await trigger.scan();now+=5_000;}
      await create().refreshStanding();await pool.ensure({boot:true});
      for(let s=30;s<70;s+=5){await trigger.scan();now+=5_000;}
      c.turn(path,turnId(2),'Thanks. Reply with just the single word: ok',now-3_000);
      for(let s=70;s<85;s+=5){now+=5_000;await trigger.scan();await settle();}
      const status=await runtime!.manage({operation:'effort-status'}) as any;
      // The team path (teamDesktopEffortReadiness) uses the same gate: a desktop member's conversation is handed over alike.
      const team=runtime!.teamDesktopEffortReadiness(CODEX,'Explain token reuse attacks');
      return {results,typed,attention:status.attention,jobs:status.helperJobs,team};
    }finally{(runtime as InstanceType<typeof ComputerUseRuntime>|null)?.dispose();recovery.close();}
  };
  const live=await replay({standing:true});
  expect(live.results).toEqual([expect.objectContaining({state:'queued'})]);
  expect(live.jobs).toEqual([expect.objectContaining({bundleId:CODEX,conversation:'Explain token reuse attacks',requested:'medium',helper:'claude'})]);
  expect(live.typed).toHaveLength(1);
  expect(live.attention).toEqual([]);
  expect(live.team).toBeNull();
  // The person's 「중단」 pauses the allowance: Control approves nothing by itself, so nothing is handed over.
  const paused=await replay({standing:true,paused:true});
  expect(paused.results).toEqual([expect.objectContaining({state:'held',reason:'host-access-needed'})]);
  expect(paused.typed).toEqual([]);
  expect(paused.team).toBe('no-grant');
  // The person's access switch without a standing allowance: a helper's request would wait for the person — not asked here.
  const asked=await replay({standing:false,personSwitch:true});
  expect(asked.results).toEqual([expect.objectContaining({state:'held',reason:'host-access-needed'})]);
  expect(asked.typed).toEqual([]);
  expect(asked.jobs).toEqual([]);
  expect(asked.team).toBe('no-grant');
});

// ── Paseo desktop (slice 2c, 2026-12-13): the local daemon's agent records announce a request; its timeline has the words. ──
const PASEO='sh.paseo.desktop';
const agentId=(n:number)=>`${String(n).padStart(8,'0')}-cccc-4ccc-8ccc-cccccccccccc`;
/** A fake local daemon: agents by id, the latest prompt per agent, and a count of reads (each read is one connection). */
function paseoWorld(){
  const records=new Map<string,{lastUserMessageAt:number;changed:string}>();
  const agents=new Map<string,{status:string;running:boolean;title:string;lastUserMessageAt:number;updatedAt:number}>();
  const prompts=new Map<string,{turnId:string;at:number;text:string}>();
  let reads=0,down=false,complete=true;const asked:string[][]=[];
  const daemon:PaseoTurnDaemon={async read(ids){reads++;asked.push([...ids]);if(down)return null;
    return {agents:[...agents].map(([id,a])=>({id,...a})),complete,
      prompts:new Map([...prompts].filter(([id])=>ids.includes(id)&&agents.get(id)?.status==='idle'&&!agents.get(id)?.running))};}};
  let mark=0;
  const send=(n:number,text:string,at:number,title='Paseo 대화 '+n)=>{
    const id=agentId(n);records.set(id,{lastUserMessageAt:at,changed:'m'+(++mark)});
    agents.set(id,{status:'running',running:true,title,lastUserMessageAt:at,updatedAt:at});
    prompts.set(id,{turnId:`foreground-turn-${n}-${at}`,at:at+6,text});
  };
  const end=(n:number,at:number,options:{touch?:boolean}={})=>{
    const id=agentId(n),a=agents.get(id)!;a.status='idle';a.running=false;a.updatedAt=at;
    if(options.touch!==false)records.get(id)!.changed='m'+(++mark);
  };
  const poller=paseoDesktopTurnPoller(()=>[...records].map(([id,r])=>({id,...r})),daemon,()=>clock.now);
  const clock={now:T0};
  return {records,agents,prompts,daemon,poller,send,end,clock,asked,get reads(){return reads;},setDown:(v:boolean)=>down=v,setComplete:(v:boolean)=>complete=v};
}
function paseoHarness(){
  const w=paseoWorld();let active=true;
  const queued:any[]=[],notes:any[]=[];
  const target:DesktopHostEffortTarget={active:()=>active,queue:input=>{queued.push(input);return {state:'queued'};},note:input=>{notes.push(input);}};
  const trigger=new DesktopEffortHostTrigger([],target,()=>w.clock.now,[w.poller]);
  return {w,trigger,queued,notes,advance:(ms:number)=>w.clock.now+=ms,setActive:(on:boolean)=>active=on};
}

test('Paseo: a request the person sent is handed over once its agent is idle again, with a turn-derived requestId and no text',async()=>{
  const h=paseoHarness();
  h.w.send(1,'이전 요청: 오타 고쳐줘',T0-60_000);h.w.end(1,T0-50_000);
  await h.trigger.scan();
  // The first poll is the baseline: nothing is read from the daemon and nothing is acted on.
  expect(h.queued).toEqual([]);expect(h.w.reads).toBe(0);
  h.advance(5_000);h.w.send(1,SECRET+' 를 조사해서 근본 원인을 찾아줘',h.w.clock.now);
  await h.trigger.scan();
  // Still running: looked at once, nothing handed over.
  expect(h.w.reads).toBe(1);expect(h.queued).toEqual([]);
  h.advance(5_000);await h.trigger.scan();
  // The record did not change and PASEO_RECHECK_MS has not passed: the daemon is not asked again.
  expect(h.w.reads).toBe(1);
  h.advance(20_000);h.w.end(1,h.w.clock.now);await h.trigger.scan();
  expect(h.queued).toHaveLength(1);
  const turn=h.w.prompts.get(agentId(1))!.turnId;
  expect(h.queued[0]).toEqual({requestId:hostTurnRequestId(PASEO,'Paseo 대화 1',turn),bundleId:PASEO,conversation:'Paseo 대화 1',level:hostRequestTier(SECRET+' 를 조사해서 근본 원인을 찾아줘')});
  expect(JSON.stringify([h.queued,h.notes])).not.toContain('비밀문구');
  // The same turn is never handed over twice.
  h.advance(5_000);h.w.records.get(agentId(1))!.changed='again';await h.trigger.scan();
  expect(h.queued).toHaveLength(1);
});

test('review #8: a Paseo prompt the person did not type (an autonomous scheduled or heartbeat turn) is not handed over',async()=>{
  const h=paseoHarness();
  await h.trigger.scan();
  h.advance(1_000);h.w.send(7,'deadlock race condition 원인 분석',h.w.clock.now);
  h.w.prompts.get(agentId(7))!.turnId=`autonomous-turn-7-${h.w.clock.now}`;
  h.w.end(7,h.w.clock.now+2_000);
  h.advance(5_000);await h.trigger.scan();
  h.advance(HOST_TURN_NAME_WAIT_MS);await h.trigger.scan();
  expect([h.queued,h.notes]).toEqual([[],[]]);
  // The person's own (foreground) prompt in the same chat still counts.
  h.advance(1_000);h.w.send(7,'deadlock race condition 원인 분석',h.w.clock.now);h.w.end(7,h.w.clock.now+2_000);
  h.advance(5_000);await h.trigger.scan();
  expect(h.queued).toHaveLength(1);
});

test('Paseo: an agent SDK foreground turn with no local user-send timestamp is not a person request',async()=>{
  const h=paseoHarness();
  await h.trigger.scan();
  h.advance(1_000);h.w.send(2,'deadlock race condition 원인 분석',h.w.clock.now);
  h.w.agents.get(agentId(2))!.lastUserMessageAt=NaN;
  h.w.end(2,h.w.clock.now+2_000);
  h.advance(5_000);await h.trigger.scan();
  expect(h.w.reads).toBe(1);
  expect([h.queued,h.notes]).toEqual([[],[]]);
});

test('Paseo: a complete local list binds exactly one Claude or Codex session',()=>{
  const id=crypto.randomUUID();
  const row={title:'Test chat',provider:'claude',persistence:{sessionId:id}};
  const codex={...row,provider:'codex',persistence:{provider:'codex',sessionId:id,nativeHandle:id}};
  expect(paseoSessionForTitle([row],true,'Test chat')).toMatchObject({id,provider:'claude'});
  expect(paseoSessionForTitle([row],false,'Test chat')).toBeNull();
  expect(paseoSessionForTitle([row,codex],true,'Test chat')).toBeNull();
  expect(paseoSessionForTitle([{...row,provider:'codex'}],true,'Test chat')).toBeNull();
  expect(paseoSessionForTitle([codex],true,'Test chat')).toMatchObject({id,provider:'codex'});
  expect(paseoSessionForTitle([{...codex,persistence:{...codex.persistence,nativeHandle:crypto.randomUUID()}}],true,'Test chat')).toBeNull();
});

test('Paseo: a request still running is looked at again after PASEO_RECHECK_MS even when its record does not change',async()=>{
  const h=paseoHarness();
  await h.trigger.scan();
  h.w.send(2,'deadlock race condition 원인 분석',h.w.clock.now+1);h.advance(5_000);
  await h.trigger.scan();expect(h.w.reads).toBe(1);
  h.w.end(2,h.w.clock.now,{touch:false});
  h.advance(PASEO_RECHECK_MS);await h.trigger.scan();
  expect(h.w.reads).toBe(2);expect(h.queued).toHaveLength(1);
});

test('Paseo: a new chat after the baseline counts; a prompt that is not the announced one, an error or an archived agent does not',async()=>{
  const h=paseoHarness();
  await h.trigger.scan();
  // A new chat (record first seen after the baseline) with a request sent since.
  h.advance(1_000);h.w.send(3,'deadlock race condition 원인 분석',h.w.clock.now);h.w.end(3,h.w.clock.now+2_000);
  // The daemon's latest prompt is another one (a later request the record did not announce): not guessed.
  h.w.send(4,'deadlock race condition 원인 분석',h.w.clock.now);h.w.end(4,h.w.clock.now+2_000);
  h.w.prompts.get(agentId(4))!.at+=60_000;
  await h.trigger.scan();
  h.w.send(5,'deadlock race condition 원인 분석',h.w.clock.now);
  h.w.send(6,'deadlock race condition 원인 분석',h.w.clock.now);
  h.advance(5_000);await h.trigger.scan();
  h.w.agents.get(agentId(5))!.status='error';h.w.agents.get(agentId(5))!.running=false;h.w.records.get(agentId(5))!.changed='e';
  h.w.agents.delete(agentId(6));h.w.records.get(agentId(6))!.changed='gone';
  h.advance(5_000);await h.trigger.scan();
  expect(h.queued.map(q=>q.conversation)).toEqual(['Paseo 대화 3']);
  // Nothing is left waiting: a later poll with no record change asks the daemon nothing.
  const reads=h.w.reads;h.advance(5_000);await h.trigger.scan();expect(h.w.reads).toBe(reads);
});

test('Paseo: the name is the agent title only when no other listed agent has it and the list is complete; otherwise held visibly',async()=>{
  const h=paseoHarness();
  await h.trigger.scan();
  h.w.send(7,'deadlock race condition 원인 분석',h.w.clock.now+1,'같은 이름');h.w.send(8,'오타',h.w.clock.now+1,'같은 이름');
  h.advance(5_000);h.w.end(7,h.w.clock.now);await h.trigger.scan();
  expect(h.queued).toEqual([]);
  // The other chat is renamed: the waiting request is handed over (names are read again while it waits).
  h.w.agents.get(agentId(8))!.title='다른 이름';h.advance(10_000);await h.trigger.scan();
  expect(h.queued.map(q=>q.conversation)).toEqual(['같은 이름']);
  // A cut list proves no name: held, then noted once as 「대화 이름을 확인하지 못함」.
  h.w.setComplete(false);
  h.w.send(9,'deadlock race condition 원인 분석',h.w.clock.now+1,'유일한 이름');h.advance(5_000);h.w.end(9,h.w.clock.now);await h.trigger.scan();
  expect(h.queued).toHaveLength(1);
  h.advance(HOST_TURN_NAME_WAIT_MS);await h.trigger.scan();
  expect(h.notes).toEqual([{code:'conversation-unconfirmed',bundleId:PASEO}]);
});

test('Paseo: a daemon that cannot be read is tried a few times, then the person is told once; nothing is guessed',async()=>{
  const h=paseoHarness();
  await h.trigger.scan();
  h.w.send(10,'deadlock race condition 원인 분석',h.w.clock.now+1);h.w.setDown(true);
  for(let i=0;i<PASEO_UNREADABLE_TRIES+2;i++){h.advance(PASEO_RECHECK_MS);await h.trigger.scan();}
  expect(h.w.reads).toBe(PASEO_UNREADABLE_TRIES);
  expect(h.notes).toEqual([{code:'record-unreadable',bundleId:PASEO}]);
  expect(h.queued).toEqual([]);
});

test('Paseo: desktop auto off forgets everything; on again starts from a new baseline',async()=>{
  const h=paseoHarness();
  await h.trigger.scan();
  h.w.send(11,'deadlock race condition 원인 분석',h.w.clock.now+1);
  h.setActive(false);h.advance(5_000);await h.trigger.scan();
  expect(h.w.reads).toBe(0);
  h.w.end(11,h.w.clock.now);h.setActive(true);h.advance(5_000);await h.trigger.scan();
  expect(h.w.reads).toBe(0);expect(h.queued).toEqual([]);
});

test('Paseo records: only a well-formed, visible agent with one record file is followed; unchanged files are not read again',()=>{
  const home=realpathSync(mkdtempSync(join(tmpdir(),'host-trigger-paseo-')));dirs.push(home);
  const project=join(home,'agents','Users-me-project'),other=join(home,'agents','Users-me-other');
  mkdirSync(project,{recursive:true});mkdirSync(other,{recursive:true});
  const write=(dir:string,id:string,row:Record<string,unknown>)=>writeFileSync(join(dir,id+'.json'),JSON.stringify({id,lastUserMessageAt:'2026-12-13T01:00:00.000Z',...row}));
  write(project,agentId(1),{title:'보이는 대화',config:{systemPrompt:SECRET}});
  write(project,agentId(2),{internal:true});
  write(project,agentId(3),{archivedAt:'2026-12-12T00:00:00Z'});
  write(project,agentId(4),{id:agentId(5)});
  write(project,agentId(6),{});write(other,agentId(6),{});
  write(project,agentId(7),{lastUserMessageAt:null});
  const read=paseoAgentRecordReader(home);
  const first=read();
  expect(first.map(r=>r.id)).toEqual([agentId(1)]);
  expect(first[0]!.lastUserMessageAt).toBe(T0);
  expect(JSON.stringify(first)).not.toContain('비밀문구');
  expect(read()).toEqual(first);
  write(project,agentId(1),{lastUserMessageAt:'2026-12-13T01:00:05.000Z'});
  expect(read()[0]!.lastUserMessageAt).toBe(T0+5_000);
});
