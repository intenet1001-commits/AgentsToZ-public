/**
 * The sidebar 「브라우저」 (B-P0, DESIGN.md B-3): the built-in browser outside any Workroom. It runs as one fixed native
 * session the person owns; an AI gets it only through the existing explicit handoff (「AI에게 넘기기」 → grant → one
 * confirmed submission into a newly started Workroom of the chosen project).
 */
import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {BROWSER_HUB_AGENTS,BROWSER_HUB_SESSION,BROWSER_HUB_TARGET,browserHubPrompt,browserHubRunningSession,browserHubSendBlock,isBrowserHubSession} from '../src/browserHub';
import {serializeWorkroomBrowserHandoff,type WorkroomBrowserHandoff} from '../src/workroomBrowserHandoff';
import type {AiTerminalRequest,AiTerminalSummary} from '../src/aiTerminalProtocol';
import {BROWSER_HUB_LAST_WORKROOM_KEY,browserHubWorkrooms,readBrowserHubLastWorkroom,rememberedBrowserHubWorkroom,sendBrowserHubToWorkroom,writeBrowserHubLastWorkroom} from '../src/browserHubSubmission';
import {pageMemoryStorage,pendingSubmissionKey,readPendingSubmission} from '../src/workroomSubmissionClient';
import {WORKROOM_SUBMISSION_FEATURE} from '../src/workroomSubmissionProtocol';

const handoff:WorkroomBrowserHandoff={workspaceId:'11111111-2222-4333-8444-555555555555',grant:'a'.repeat(64),epoch:3,title:'주문 목록',host:'shop.example',createdAt:1};

test('the hub session is a valid native view id and never a Workroom session id',()=>{
  // native/workroom-browser/src/lib.rs safe_id: 8..=160 ASCII letters, digits, '-' or '_'.
  expect(BROWSER_HUB_SESSION).toMatch(/^[A-Za-z0-9_-]{8,160}$/);
  // Workroom sessions are UUIDs (aiTerminalService); the hub id must not look like one.
  expect(BROWSER_HUB_SESSION).not.toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-/i);
  expect(BROWSER_HUB_TARGET).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
  expect(isBrowserHubSession(BROWSER_HUB_SESSION)).toBe(true);
  expect(isBrowserHubSession('helpdesk-assist-browser')).toBe(false);
});
test('the hub is always «running» for the browser host; every other id keeps the Workroom answer',()=>{
  const seen:string[]=[];const workroom=(id:string)=>{seen.push(id);return id==='live-session'?{targetId:'project-a'}:null;};
  expect(browserHubRunningSession(BROWSER_HUB_SESSION,workroom)).toEqual({targetId:BROWSER_HUB_TARGET});
  expect(browserHubRunningSession('live-session',workroom)).toEqual({targetId:'project-a'});
  expect(browserHubRunningSession('gone-session',workroom)).toBeNull();
  expect(seen).toEqual(['live-session','gone-session']);
});
test('the api server wires the hub into the Workroom browser host as a personal space',()=>{
  const source=readFileSync(new URL('../api-server.ts',import.meta.url),'utf8');
  // A boolean, so a failure does not print the whole server source.
  expect(source.includes('new WorkroomBrowserHost({runningSession:id=>browserHubRunningSession(id,id=>aiTerminalService.runningSession(id)),personal:isBrowserHubSession,')).toBe(true);
});
test('sending is refused with a reason until the handoff is live, a project is chosen and there is a task',()=>{
  const ready={task:'이 페이지의 주문 3건을 표로 정리해 줘',projectId:'project-a',handoff,expired:false,busy:false};
  expect(browserHubSendBlock(ready)).toBeNull();
  expect(browserHubSendBlock({...ready,busy:true})).toBe('busy');
  expect(browserHubSendBlock({...ready,handoff:null})).toBe('no-handoff');
  expect(browserHubSendBlock({...ready,expired:true})).toBe('expired');
  expect(browserHubSendBlock({...ready,projectId:''})).toBe('no-project');
  expect(browserHubSendBlock({...ready,task:'   '})).toBe('no-task');
});
test('the first request is the task plus the existing access block, with the grant exactly once',()=>{
  const prompt=browserHubPrompt('  표로 정리해 줘  ',handoff,'열어 둔 브라우저 탭({title} · {host})의 제어권을 넘깁니다.');
  expect(prompt).toBe(serializeWorkroomBrowserHandoff('표로 정리해 줘',handoff,'열어 둔 브라우저 탭({title} · {host})의 제어권을 넘깁니다.'));
  expect(prompt.split(handoff.grant)).toHaveLength(2);
  expect(prompt.startsWith('표로 정리해 줘\n\n')).toBe(true);
});
test('only AIs that keep a first request interactive are offered',()=>{
  // Hermes `chat -q` answers once and exits (DESIGN.md K, Hermes 0.20.5): it would drop the handed-over browser.
  expect([...BROWSER_HUB_AGENTS]).toEqual(['codex','claude']);
});

const existingWorkroom:AiTerminalSummary={
  id:'existing-room',targetId:'project-a',agent:'codex',state:'running',
  createdAt:'2026-11-20T00:00:00Z',exitCode:null,cols:100,rows:28,
};

test('the destination list includes running sessions of the exact registered target and agent',()=>{
  expect(browserHubWorkrooms([
    existingWorkroom,
    {...existingWorkroom,id:'wrong-project',targetId:'project-b'},
    {...existingWorkroom,id:'wrong-agent',agent:'claude'},
    {...existingWorkroom,id:'exited-room',state:'exited'},
  ],'project-a','codex')).toEqual([existingWorkroom]);
});

test('the hub writes once to the exact Workroom and keeps only the original receipt metadata on a lost response',async()=>{
  const storage=pageMemoryStorage(), requests:AiTerminalRequest[]=[];
  const key=pendingSubmissionKey('local',existingWorkroom.id);
  let fail=false;
  const send=()=>sendBrowserHubToWorkroom({
    selected:existingWorkroom,targetId:'project-a',agent:'codex',text:browserHubPrompt('표로 정리',handoff,'브라우저')+'\r',
    storage,verifyHandoff:async()=>true, newId:()=>`test-request-${requests.length}`,
    terminal:async request=>{
      requests.push(request);
      if(request.operation==='list')return {sessions:[existingWorkroom],features:[WORKROOM_SUBMISSION_FEATURE]};
      if(request.submission?.phase!=='single') throw Error('expected one whole submission');
      expect(readPendingSubmission(storage,key)?.id).toBe(request.submission.id);
      expect(storage.getItem(key)).not.toContain(handoff.grant);
      expect(request.sessionId).toBe(existingWorkroom.id);
      if(fail) throw Error('response lost');
      return {submission:{id:request.submission.id,state:'written',revision:0,storeId:'store-001',epoch:'epoch-001'}};
    },
  });
  expect(await send()).toBe('written');
  expect(readPendingSubmission(storage,key)).toBeNull();
  fail=true;
  expect(await send()).toBe('unconfirmed');
  const pending=readPendingSubmission(storage,key);
  expect(pending?.id).toBe('test-request-3');
  expect(await send()).toBe('pending');
  expect(readPendingSubmission(storage,key)).toEqual(pending);
  expect(requests.map(request=>request.operation)).toEqual(['list','submission','list','submission','list']);
});

test('the hub sends nothing if the selected Workroom disappeared or the page grant changed',async()=>{
  const send=(sessions:AiTerminalSummary[],verified:boolean)=>sendBrowserHubToWorkroom({
    selected:existingWorkroom,targetId:'project-a',agent:'codex',text:'확인\r',
    storage:pageMemoryStorage(),verifyHandoff:async()=>verified,
    terminal:async request=>{
      expect(request.operation).toBe('list');
      return {sessions,features:[WORKROOM_SUBMISSION_FEATURE]};
    },
  });
  expect(await send([{...existingWorkroom,id:'different-room'}],true)).toBe('unavailable');
  expect(await send([existingWorkroom],false)).toBe('expired');
});

test('a plain reply is submitted once to the selected session without opening or forwarding a page',async()=>{
  const requests:AiTerminalRequest[]=[];
  expect(await sendBrowserHubToWorkroom({
    selected:existingWorkroom,targetId:'project-a',agent:'codex',text:'후속 질문\r',
    storage:pageMemoryStorage(),newId:()=>crypto.randomUUID(),
    terminal:async request=>{
      requests.push(request);
      if(request.operation==='list')return {sessions:[existingWorkroom],features:[WORKROOM_SUBMISSION_FEATURE]};
      if(request.submission?.phase!=='single')throw Error('expected one whole submission');
      return {submission:{id:request.submission.id,state:'written',revision:0,storeId:'store-001',epoch:'epoch-001'}};
    },
  })).toBe('written');
  expect(requests.map(request=>request.operation)).toEqual(['list','submission']);
  expect(requests[1]).toMatchObject({
    sessionId:existingWorkroom.id,submission:{data:Buffer.from('후속 질문\r').toString('base64')},
  });
});

test('each project remembers its own last Workroom, and only a running one of that AI is offered again',()=>{
  const storage=pageMemoryStorage();
  writeBrowserHubLastWorkroom(storage,'project-a',{agent:'codex',sessionId:existingWorkroom.id});
  writeBrowserHubLastWorkroom(storage,'project-b',{agent:'claude',sessionId:'other-room'});
  const remembered=readBrowserHubLastWorkroom(storage,'project-a');
  expect(remembered).toEqual({agent:'codex',sessionId:existingWorkroom.id});
  expect(rememberedBrowserHubWorkroom(remembered,'codex',[existingWorkroom])).toEqual(existingWorkroom);
  // Another AI, or the session gone from this project's running list: nothing is preselected.
  expect(rememberedBrowserHubWorkroom(remembered,'claude',[existingWorkroom])).toBeUndefined();
  expect(rememberedBrowserHubWorkroom(remembered,'codex',[])).toBeUndefined();
  // 「새 워크룸」 forgets only that project.
  writeBrowserHubLastWorkroom(storage,'project-a',null);
  expect(readBrowserHubLastWorkroom(storage,'project-a')).toBeNull();
  expect(readBrowserHubLastWorkroom(storage,'project-b')).toEqual({agent:'claude',sessionId:'other-room'});
  // Nothing but the AI and the session ID is kept.
  expect(Object.keys(JSON.parse(storage.getItem(BROWSER_HUB_LAST_WORKROOM_KEY)!)['project-b'])).toEqual(['agent','sessionId']);
});

test('a damaged or hostile record is ignored, and storage that throws only loses the convenience',()=>{
  const storage=pageMemoryStorage();
  storage.setItem(BROWSER_HUB_LAST_WORKROOM_KEY,JSON.stringify({'project-a':{agent:'hermes',sessionId:'x'},'project-b':{agent:'codex',sessionId:'bad id with spaces'}}));
  expect(readBrowserHubLastWorkroom(storage,'project-a')).toBeNull();
  expect(readBrowserHubLastWorkroom(storage,'project-b')).toBeNull();
  storage.setItem(BROWSER_HUB_LAST_WORKROOM_KEY,'{not json');
  expect(readBrowserHubLastWorkroom(storage,'project-a')).toBeNull();
  const broken={getItem:()=>{throw Error('blocked');},setItem:()=>{throw Error('blocked');}};
  expect(readBrowserHubLastWorkroom(broken,'project-a')).toBeNull();
  expect(()=>writeBrowserHubLastWorkroom(broken,'project-a',{agent:'codex',sessionId:'room'})).not.toThrow();
});
