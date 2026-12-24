/**
 * 「아젠투지 대화」 window (2026-11-07) in a real browser.
 *
 * The server behind the page is the real OPS dispatch (src/opsRequestDispatch.ts) writing the real encrypted sending
 * ledger (src/opsSentLedger.ts) in a temporary folder. Only the other devices are fake: their answers come from
 * `answer()` below. Nothing reaches the live sidecar (3001), the community or Supabase.
 *
 * Covers: rooms built from the device list (2호 Windows reads 「준비 중」, a device joining later gets a 「새 기기」 room,
 * a device that left keeps a history-only room), sending and polling to a result, an unknown outcome checked and
 * resent under the same ID only, a refusal before anything left keeping the draft, 전체방 (room lines, no chat box) and 「모든 OPS에 묻기」
 * with one row per device, the room parameter, the hand-off to the main window, this Mac's own room reading the real
 * receiving ledger (src/opsRequestStore.ts through OpsRequestHost.received), the phone-width layout, and the 업무 스레드
 * 3호's OPS opened for a finished task: its card in the task row, its question and a reply through the thread route.
 * 전체방 also reads pending Workroom questions on each authorized peer, with an exact per-question Workroom hand-off.
 *
 * Use: ./node_modules/.bin/vite build --outDir <dir> && bun tests/agentstoz-rooms.e2e.mjs <dir>
 */
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createOpsRequestDispatch,communityControlRouteFailure} from '../src/opsRequestDispatch.ts';
import {OpsSentLedger,opsSentLedgerQuery} from '../src/opsSentLedger.ts';
import {AgentDialogueHostError} from '../src/agentDialogueHost.ts';
import {OpsRequestStore} from '../src/opsRequestStore.ts';
import {OpsRequestHost} from '../src/opsRequestHost.ts';

const dist=process.argv[2];
if(!dist)throw new Error('Pass an isolated Vite build directory');
const shots=process.env.ROOMS_SHOTS??null;

const dataDir=mkdtempSync(join(tmpdir(),'atz-rooms-e2e-'));
const ledger=new OpsSentLedger(dataDir,{read:async()=>Buffer.alloc(32,9),create:async()=>Buffer.alloc(32,9)});
const fresh=()=>new Date(Date.now()-30_000).toISOString();
// This Mac's receiving side: the real host and encrypted store, with a fake OPS start. 3호 gave it two tasks.
const receivedPrompts=[];
const receiving=new OpsRequestHost({store:new OpsRequestStore(dataDir,{read:async()=>Buffer.alloc(32,7),create:async()=>Buffer.alloc(32,7)}),
  binding:()=>({scope:'rooms-e2e-ops',targetId:'registered_ops',agent:'claude'}),peerActive:async()=>true,
  start:async input=>{receivedPrompts.push(input.prompt);return {id:'session_'+receivedPrompts.length,targetId:input.targetId,agent:input.agent,state:'running',
    createdAt:new Date().toISOString(),exitCode:null,cols:100,rows:28};},
  inspect:async()=>({state:'running',awaitingAnswer:false}),now:()=>Date.now()});
const receivedFrom={endpointId:'10000000-0000-4000-8000-0000000000aa',deviceId:'dev3',name:'아젠투지3호-회사 / 아젠투지(OPS)'};
const receivedDone=crypto.randomUUID(),receivedRunning=crypto.randomUUID();
await receiving.receive({kind:'ops-request',operation:'submit',requestId:receivedDone,text:'1호 빌드 번호 알려줘'},receivedFrom);
await receiving.tick();
await receiving.complete({requestId:receivedDone,capability:receivedPrompts[0].match(/capability=([a-f0-9]{64})/)[1],state:'completed',
  result:'1호는 2465입니다.',evidence:'설치된 앱 Info.plist 확인.'});
await receiving.receive({kind:'ops-request',operation:'submit',requestId:receivedRunning,text:'화면 연결 상태 확인해 줘'},receivedFrom);
await receiving.tick();
const id=n=>`50000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const DEVICES={
  pc2:{endpointId:id(2),deviceId:'dev2',displayName:'아젠투지2호 / 아젠투지(OPS)',kind:'ops',platform:'win32'},
  mac3:{endpointId:id(3),deviceId:'dev3',displayName:'아젠투지3호-회사 / 아젠투지(OPS)',kind:'ops',platform:'darwin'},
  mac4:{endpointId:id(4),deviceId:'dev4',displayName:'아젠투지4호 / 아젠투지(OPS)',kind:'ops',platform:'darwin'},
  mac5:{endpointId:id(5),deviceId:'dev5',displayName:'아젠투지5호-집 / 아젠투지(OPS)',kind:'ops',platform:'darwin'},
};
let listed=['pc2','mac3','mac5'];
/** What the sidecar's own list says at send time only; the window keeps showing its older listing. */
let sendSideOverride={};
const listing=(sendSide=false)=>listed.map(key=>({...DEVICES[key],...(sendSide?sendSideOverride[key]:undefined),lastSeenAt:fresh()}));
/** 5호 answers no read until released, so its 「접수 미확정」 row stays put while the test looks at it. */
let fiveReads=false;
/** Who leads 전체방, as this Mac's sidecar reads it from the lease (src/communitySeniorLease.ts). */
let seniorNow={state:'off'};
/** The seats the database has (src/communitySeatSql.ts). */
let seatsNow=null;

// The fake receivers. 3호 finishes after two reads; 5호's first submit times out (it was admitted), later reads find it.
const tasks=new Map(),calls=[];
const receipt=(requestId,state,extra={})=>({version:'ops-request-v1',requestId,state,createdAt:Date.now(),updatedAt:Date.now(),windowOpened:true,...extra});
// The 업무 스레드 3호's OPS opened for the first finished task (src/opsRequestHost.ts startThread), read and answered through
// the community Workroom thread route exactly as the 업무 스레드 window does.
const THREAD_ID='ops-'+'b'.repeat(40),threadAt=new Date().toISOString();
const thread={id:THREAD_ID,title:'랜딩 페이지',agent:'claude',sessionId:'sess_thread_0001',state:'needs-answer',revision:2,createdAt:threadAt,updatedAt:threadAt};
const threadMessages=[{id:'msg_request_1',seq:1,role:'user',kind:'request',text:'랜딩 페이지를 만들어 주세요.',at:threadAt,delivery:'written'},
  {id:'msg_question_2',seq:2,role:'assistant',kind:'question',text:'주 색은 파랑으로 할까요?',at:threadAt,delivery:'recorded'}];
const threadCalls=[];
const WIN_THREAD_ID='win-thread-0001',WIN_TARGET_ID='project_windows';
const windowsThread={...thread,id:WIN_THREAD_ID,sessionId:'win_session_0001'};
const windowsQuestion={...threadMessages[1],id:'msg_windows_2',text:'Windows 빌드에 넣을 버전을 확정해 주세요.'};
const finishedThread={...thread,id:'finished-thread',title:'이미 완료된 업무',sessionId:null,state:'completed'};
const endedThread={...thread,id:'ended-thread-0001',title:'이미 종료된 워크룸',sessionId:'ended_session_0001'};
const endedNotice={...windowsQuestion,id:`exit_${endedThread.sessionId}`,role:'system',kind:'notice',text:'워크룸이 종료되었습니다.'};
const pendingCalls=[];
let heldWindowsProjects;
let threadTask=null;
function pendingAnswer(endpointId,request){
  const body=request?.body,workspace=body?.workspace;
  if(request?.kind==='projects'){
    if(endpointId===id(5))return {ok:false,error:'다른 기기의 응답을 확인하지 못했습니다.'};
    const targetId=endpointId===id(2)?WIN_TARGET_ID:'project_landing';
    const deviceName=Object.values(DEVICES).find(device=>device.endpointId===endpointId).displayName;
    return {ok:true,body:{projects:[{targetId,label:'랜딩 페이지'}],opsTargetId:null,deviceName}};
  }
  if(request?.kind!=='terminal'||body?.operation!=='workspace')return null;
  if(workspace?.action==='workroom.threads.list'){
    pendingCalls.push({endpointId,targetId:body.targetId,pendingOnly:workspace.thread.pendingOnly===true});
    if(endpointId===id(2)&&body.targetId===WIN_TARGET_ID){
      const threads=[windowsThread,endedThread,finishedThread].filter(row=>!workspace.thread.pendingOnly||row.state==='needs-answer');
      return {ok:true,body:{result:{kind:'workspace',action:workspace.action,threads:{threads,nextThreadId:null}}}};
    }
    if(endpointId===id(3)&&body.targetId==='project_landing'){
      // This peer predates the optional filter but still supports the authorized project list.
      if(workspace.thread.pendingOnly)return {ok:false,error:'커뮤니티 작업 스레드 형식을 확인하세요.'};
      return {ok:true,body:{result:{kind:'workspace',action:workspace.action,threads:{threads:[thread,finishedThread],nextThreadId:null}}}};
    }
  }
  if(endpointId===id(2)&&body.targetId===WIN_TARGET_ID&&workspace?.action==='workroom.threads.read'){
    if(workspace.thread.threadId===WIN_THREAD_ID)
      return {ok:true,body:{result:{kind:'workspace',action:workspace.action,threads:{thread:{...windowsThread},messages:[windowsQuestion]}}}};
    if(workspace.thread.threadId===endedThread.id)
      return {ok:true,body:{result:{kind:'workspace',action:workspace.action,threads:{thread:endedThread,messages:[endedNotice]}}}};
  }
  return null;
}
function threadAnswer(endpointId,request){
  const pending=pendingAnswer(endpointId,request);
  if(pending)return pending;
  const body=request?.body,workspace=body?.workspace;
  if(request?.kind!=='terminal'||body?.operation!=='workspace'||endpointId!==id(3)||workspace?.thread?.threadId!==THREAD_ID||body.targetId!=='project_landing')
    return {ok:false,error:'not in fixture'};
  threadCalls.push({action:workspace.action,requestId:body.requestId,...workspace.thread});
  if(workspace.action==='workroom.threads.reply'){
    if(workspace.thread.expectedRevision!==thread.revision)return {ok:false,error:'스레드가 바뀌었습니다.'};
    threadMessages.push({id:'msg_reply_'+threadMessages.length,seq:threadMessages.length+1,role:'user',kind:'reply',text:workspace.thread.text,at:new Date().toISOString(),delivery:'written'});
    thread.state='running';thread.revision++;
  }
  return {ok:true,body:{result:{kind:'workspace',action:workspace.action,threads:{thread:{...thread},messages:threadMessages.slice(-20)}}}};
}
async function answer(endpointId,request){
  calls.push({endpointId,operation:request.operation,requestId:request.requestId,text:request.text});
  if(request.operation==='threads'){
    const task=tasks.get(endpointId+'|'+request.requestId);
    if(!task)return {ok:false,error:'이 기기에서 접수한 작업을 찾지 못했습니다.'};
    // The first finished task of 3호 went to a 업무 스레드; every other task has none.
    if(endpointId===id(3)&&task.reads>=2&&(!threadTask||threadTask===request.requestId)){threadTask=request.requestId;
      return {ok:true,body:{requestId:request.requestId,threads:[{threadId:THREAD_ID,targetId:'project_landing',label:'랜딩 페이지',createdAt:Date.now()}]}};}
    return {ok:true,body:{requestId:request.requestId,threads:[]}};
  }
  const device=Object.values(DEVICES).find(d=>d.endpointId===endpointId);
  const key=endpointId+'|'+request.requestId;
  if(request.operation==='submit'){
    if(!tasks.has(key))tasks.set(key,{text:request.text,reads:0});
    if(device.deviceId==='dev5'&&tasks.get(key).reads===0&&!tasks.get(key).timedOut){tasks.get(key).timedOut=true;
      throw new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_TIMEOUT','상대 기기가 제때 답하지 않았습니다.',504);}
    return {ok:true,body:{receipt:receipt(request.requestId,'queued')}};
  }
  if(device.deviceId==='dev5'&&!fiveReads)throw new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_TIMEOUT','상대 기기가 제때 답하지 않았습니다.',504);
  const task=tasks.get(key);
  if(!task)return {ok:false,error:'이 작업 요청을 찾지 못했습니다.'};
  task.reads++;
  // A task that stops on the CLI's own approval screen: the receiver reports needs-attention and stays there.
  if(task.text.startsWith('[승인]'))return {ok:true,body:{receipt:receipt(request.requestId,'needs-attention',{agent:'codex',sessionId:'session-'+request.requestId.slice(-8),targetId:'target-01'})}};
  return {ok:true,body:{receipt:task.reads>=2?receipt(request.requestId,'completed',{agent:'claude',result:`${device.displayName.split(' / ')[0]} 결과: ${task.text.slice(0,40)}`,evidence:'git log -3'})
    :receipt(request.requestId,'running',{agent:'claude',sessionId:'s-'+request.requestId.slice(-4),targetId:'t1'})}};
}
const dispatch=createOpsRequestDispatch({host:{complete:async()=>{throw Error('not used');}},ledger,sleep:async()=>{},
  devices:async()=>({inside:true,devices:listing(true)}),call:(endpointId,request)=>answer(endpointId,request)});

// 전체방: the community chat in the shape the phone and the Mac both read.
const messages=[{seq:1,from:'아젠투지3호-회사',self:false,kind:'chat',text:'3호 업데이트 끝났습니다.',at:new Date(Date.now()-3_600_000).toISOString()}];
const community=after=>({inside:true,roomId:'60000000-0000-4000-8000-000000000001',unread:0,
  members:[{name:'아젠투지1호',kind:'ops',self:true},{name:'아젠투지3호-회사',kind:'ops',self:false}],devices:[],
  messages:messages.filter(m=>m.seq>(after??0)),nextSeq:messages.length?messages[messages.length-1].seq:0});
const announcementRoomId=community().roomId;
let pendingAnnouncements=[{roomId:announcementRoomId,seq:40,text:'한도 소진 후 자동 리셋',from:'아젠투지3호-회사',createdAt:fresh()}];
const publishedAnnouncements=new Map(),announcementAttempts=[];
let dropAnnouncementReply=true;

const json=(body,status=200)=>Response.json(body,{status});
// 「확인 필요」 (src/agentstozNeedsMe.ts): a bot whose routine stopped for the person, set only by its own check at the end.
const NEED_BOT='bot_'+'e'.repeat(24),NEED_ROUTINE='rt_needs_human_1',NEED_CONVERSATION='conv_needs_1';
let needBots=null;const botPosts=[];
const needBot=()=>({botId:NEED_BOT,name:'운영 봇',scope:{kind:'general'},scopeName:'범용',brain:{agent:'claude'},toolset:'general',instructions:'',approval:'auto',
  enabled:true,revision:1,createdAt:fresh(),updatedAt:fresh(),session:null,launch:{ok:true}});
const needRoutine=()=>({id:NEED_ROUTINE,botId:NEED_BOT,botRevision:1,title:'아침 정리',prompt:'어젯밤 기기 상태를 세 줄로',intentHash:'f'.repeat(64),
  nextAt:Date.now()+3_600_000,intervalMs:86_400_000,expiresAt:Date.now()+7*86_400_000,maxRuns:7,runCount:1,attempts:1,retryAt:0,state:'needs-human',revision:3,
  reason:'보냈는지 확인하지 못했습니다. 대화를 확인한 뒤 루틴을 다시 켜세요.',createdAt:Date.now()-86_400_000,updatedAt:Date.now()-60_000,conversationId:NEED_CONVERSATION,
  lastRun:{id:'run_1',attempt:1,at:Date.now()-60_000,owner:'host',conversationId:NEED_CONVERSATION,state:'unknown',reason:'보냈는지 확인하지 못했습니다. 같은 요청을 자동으로 다시 보내지 않습니다.'}});
const needConversation=()=>({id:NEED_CONVERSATION,title:'아침 정리',agent:'claude',sessionId:null,state:'completed',revision:2,createdAt:fresh(),updatedAt:fresh(),botId:NEED_BOT});
const profileRef='c'.repeat(64),communityBinding='d'.repeat(64);
let ceoSnapshot={revision:'0',entries:[]};
const ceoOps=[];
const server=Bun.serve({hostname:'127.0.0.1',port:Number(process.env.E2E_PORT??0),fetch:async req=>{
  const url=new URL(req.url);
  if(url.pathname==='/api/user-profile'&&req.method==='POST'){
    const {operation,confirmed,expectedRevision,entries}=await req.json();
    ceoOps.push(operation);
    if(operation==='projects')return json({success:true,projects:[]});
    if(operation==='community-read')return json({success:true,ceoState:'shared',localPending:0,profile:ceoSnapshot,communityBinding});
    if(operation==='community-save'&&confirmed&&expectedRevision===ceoSnapshot.revision){
      ceoSnapshot={revision:crypto.randomUUID(),entries};
      return json({success:true,ceoState:'shared',profile:ceoSnapshot,communityBinding});
    }
    return json({success:false,error:'profile fixture rejected request'},409);
  }
  // 「이 기기의 봇」 in the sidebar reads this Mac's bots: none here (the bots' own states are covered by bot-chat-window-ui).
  if(url.pathname==='/api/control-profile/bots'&&req.method==='GET')return json({success:true,bots:needBots?[needBot()]:[],projects:[]});
  if(url.pathname==='/api/control-profile/bots'&&req.method==='POST'&&needBots){
    const body=await req.json();botPosts.push(body.action);
    if(body.action==='routines')return json({success:true,routines:body.bot.botId===NEED_BOT?[needRoutine()]:[]});
    if(body.action==='conversations')return json({success:true,conversations:body.bot.botId===NEED_BOT?[needConversation()]:[]});
    if(body.action==='conversation')return json({success:true,page:{conversation:needConversation(),messages:[],nextBefore:null,repliesInChat:true,sending:false}});
    if(body.action==='memory')return json({success:true,memory:{text:'',revision:0,updatedAt:null}});
    return json({success:false,error:'not in fixture'},400);
  }
  if(url.pathname==='/api/agent-dialogue/control'&&req.method==='POST'){
    const body=await req.json();
    try{
      if(body.operation==='devices')return json({success:true,inside:true,deviceId:'dev1',devices:listing(),unread:1,lastMessageAt:null});
      if(body.operation==='seats')return json({success:true,seats:seatsNow,canWrite:false,senior:seniorNow});
      if(body.operation==='ops-ledger')return json({success:true,...await ledger.page(opsSentLedgerQuery(body))});
      if(body.operation==='ops-action')return json({success:true,...(body.expectedDeviceId===undefined
        ?await dispatch(body.request):await dispatch.submitToDevice(body.request,body.expectedDeviceId))});
      if(body.operation==='ops-received')return json({success:true,...await receiving.receivedPage(undefined,undefined,typeof body.rev==='string'?body.rev:undefined)});
      if(body.operation==='call'){
        if(body.targetEndpointId===id(2)&&body.request.kind==='projects'&&heldWindowsProjects)await heldWindowsProjects;
        return json({success:true,response:threadAnswer(body.targetEndpointId,body.request)});
      }
      return json({success:false,error:'not in fixture'},400);
    }catch(error){const failure=communityControlRouteFailure(error);return json(failure.body,failure.status);}
  }
  if(url.pathname==='/api/agent-dialogue/manage'&&req.method==='POST'){
    const body=await req.json();
    if(body.operation==='community-read')return json({success:true,community:community(body.afterSeq)});
    if(body.operation==='announcement-list')
      return json({success:true,inside:true,pending:pendingAnnouncements,sent:[...publishedAnnouncements.values()]});
    if(body.operation==='announcement-confirm'){
      assert.equal(body.roomId,announcementRoomId);
      pendingAnnouncements=pendingAnnouncements.filter(notice=>notice.seq!==body.seq);
      return json({success:true,confirmed:true,roomId:body.roomId,seq:body.seq,confirmedAt:fresh()});
    }
    if(body.operation==='announcement-send'){
      announcementAttempts.push(body.requestId);
      if(!publishedAnnouncements.has(body.requestId))publishedAnnouncements.set(body.requestId,{
        seq:41,text:body.text,createdAt:fresh(),recipients:[
          {participantId:id(2),name:'아젠투지2호',confirmedAt:null},
          {participantId:id(3),name:'아젠투지3호',confirmedAt:fresh()},
        ],
      });
      if(dropAnnouncementReply){dropAnnouncementReply=false;return json({success:false,error:'응답 지연'},504);}
      return json({success:true,roomId:announcementRoomId,seq:41,recipientCount:2});
    }
    if(body.operation==='community-send'){messages.push({seq:messages.length+1,from:'아젠투지1호',self:true,kind:'chat',text:body.text,at:new Date().toISOString()});
      return json({success:true,community:community(body.afterSeq)});}
    return json({success:false,error:'not in fixture'},400);
  }
  if(url.pathname.startsWith('/api/'))return json({success:false,error:'not in fixture'},404);
  const file=Bun.file(join(dist,url.pathname==='/'?'index.html':url.pathname));
  return file.size?new Response(file):new Response(Bun.file(join(dist,'index.html')));
}});
const base=`http://127.0.0.1:${server.port}`;

let browser;const results=[];
const pass=name=>{results.push(name);console.log(`✓ ${name}`);};
const room=(page,key)=>page.locator(`[data-testid="rooms-item"][data-room="${key}"]`);
const shot=async(page,name)=>{if(shots)await page.screenshot({path:join(shots,name+'.png'),fullPage:false});};

/**
 * 「확인 필요」: an unknown-outcome request to 5호 and a bot routine stopped for the person are listed with what happened;
 * an item opens its row or the bot's routines, and the list itself sends, checks and answers nothing.
 */
async function verifyNeedsMe(browser){
  // The submit to 5호 times out after it may have been admitted, and nothing answers 5호 meanwhile: its outcome stays unknown.
  fiveReads=false;
  const listedBefore=listed;listed=['pc2','mac3','mac5'];
  const unknownId=crypto.randomUUID();
  await dispatch.submitToDevice({operation:'submit',endpointId:id(5),requestId:unknownId,text:'야간 백업 상태 알려줘'},'dev5').catch(()=>{});
  needBots=true;
  const context=await browser.newContext({viewport:{width:1100,height:760}});
  const page=await context.newPage();
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const sends=[];
  page.on('request',request=>{
    if(request.method()!=='POST')return;
    const body=request.postDataJSON?.();
    if(request.url().endsWith('/api/agent-dialogue/control')&&body?.operation==='ops-action')sends.push({url:'ops-action',operation:body.request?.operation,requestId:body.request?.requestId});
    if(request.url().endsWith('/api/control-profile/bots')&&!['conversations','routines','conversation','memory'].includes(body?.action))sends.push({url:'bots',action:body?.action});
  });
  try{
    await page.goto(`${base}/?agentstoz-rooms=1&room=all`);
    await page.getByTestId('rooms-hall').waitFor();
    const callsBefore=calls.length;
    await page.waitForFunction(()=>Number(document.querySelector('[data-testid="rooms-needs-count"]')?.textContent)>=2,null,{timeout:45_000});
    const opened=page.getByTestId('rooms-open-needs');
    assert.match(await opened.getAttribute('aria-label')??await opened.innerText(),/확인 필요/);
    await opened.click();
    const pane=page.getByTestId('rooms-needs');await pane.waitFor();
    const unknownItem=pane.locator(`[data-testid="rooms-needs-item"][data-key="request:${unknownId}"]`);
    const routineItem=pane.locator(`[data-testid="rooms-needs-item"][data-key="routine:${NEED_ROUTINE}"]`);
    await unknownItem.waitFor();await routineItem.waitFor();
    assert.match(await unknownItem.getByTestId('rooms-needs-title').innerText(),/5호-집에 맡긴 작업 · 접수 미확정/);
    assert.match(await unknownItem.innerText(),/야간 백업 상태 알려줘/);
    assert.match(await unknownItem.getByTestId('rooms-needs-detail').innerText(),/새 작업으로 보내지 말고 같은 요청을 확인하세요/);
    assert.equal(await unknownItem.getByTestId('rooms-needs-open').innerText(),'기기 방에서 보기');
    assert.match(await routineItem.getByTestId('rooms-needs-title').innerText(),/운영 봇 루틴이 멈췄습니다/);
    assert.match(await routineItem.getByTestId('rooms-needs-detail').innerText(),/대화를 확인한 뒤 루틴을 다시 켜세요/);
    // The list holds no button that acts: only the one that opens the place.
    assert.equal(await pane.locator('button:not([data-testid="rooms-needs-open"])').count(),0);
    await page.waitForTimeout(1_500);
    if(process.env.NEEDS_ME_SHOT)await page.screenshot({path:process.env.NEEDS_ME_SHOT});
    assert.deepEqual(sends,[],'showing the list sends nothing');
    assert.equal(calls.slice(callsBefore).filter(c=>c.operation==='submit').length,0,'no submit while the list is shown');

    // The request item opens 5호's room on that exact row, marked; nothing is resent.
    await unknownItem.getByTestId('rooms-needs-open').click();
    await page.getByTestId('rooms-device').waitFor();
    assert.equal(await page.getByTestId('rooms-device').getAttribute('data-device'),'dev5');
    const row=page.locator(`[data-testid="rooms-request"][data-request="${unknownId}"]`);
    await row.waitFor();
    await page.waitForFunction(rid=>document.querySelector(`[data-request="${rid}"]`)?.getAttribute('data-focused')==='true',unknownId);
    assert.ok(await row.evaluate(el=>{const r=el.getBoundingClientRect(),v=el.closest('ol').getBoundingClientRect();return r.bottom>v.top&&r.top<v.bottom;}),'the row is in view');
    assert.equal(sends.filter(s=>s.operation==='submit'||s.operation==='ask').length,0,'opening the row resends nothing');
    assert.equal(calls.slice(callsBefore).filter(c=>c.operation==='submit').length,0);

    // The routine item opens the bot with its routines shown; the routine is not resumed or run.
    await page.getByTestId('rooms-open-needs').click();
    await routineItem.getByTestId('rooms-needs-open').click();
    await page.getByTestId('bot-chat-routines-panel').waitFor();
    const routineRow=page.getByTestId('bot-chat-routine');
    await routineRow.waitFor();
    assert.equal(await routineRow.getAttribute('data-state'),'needs-human');
    assert.equal(await page.getByTestId('bot-chat-routine-resume').count(),1,'the person resumes it there, with its own confirmation');
    assert.deepEqual(sends.filter(s=>s.url==='bots'),[],'no routine change, run or bot send');
    assert.deepEqual(errors,[]);
  }finally{needBots=null;fiveReads=true;listed=listedBefore;await context.close();}
  pass('「확인 필요」 lists an unknown-outcome request and a stopped routine, opens each in place, and sends nothing');
}

async function verifyDesktopNavigationAndWindowsOps(browser,platform){
  const context=await browser.newContext({viewport:{width:1024,height:720}});
  await context.addInitScript(platform=>{
    Object.defineProperty(navigator,'platform',{value:platform});
    window.isTauri=true;
    window.nativeCalls=[];
    window.opsReceiverResponse='unavailable';
    window.nativeRooms=[];
    window.__TAURI_INTERNALS__={
      metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},
      transformCallback:()=>1,
      invoke:async(command,args)=>{
        if(command.startsWith('plugin:event|'))return 1;
        const operation=args?.body?.operation;
        window.nativeCalls.push(operation??command);
        if(command==='agent_dialogue_control_request'){
          if(operation==='windows-ops-receiver'){
            if(window.opsReceiverResponse==='unavailable')return {status:503,body:{success:false,error:'Fixture: local service unavailable'}};
            if(window.opsReceiverResponse==='empty')return {status:200,body:{success:true}};
            const windowsOps=window.opsReceiverResponse==='ready'?{receive:'ready'}:{receive:'blocked',reason:'not-enrolled'};
            return {status:200,body:{success:true,windowsOps}};
          }
          const body=operation==='devices'?{success:true,inside:true,deviceId:'dev2',devices:[]}
            :{success:true,requests:[],fanouts:[],rows:[]};
          return {status:200,body};
        }
        if(command==='open_agentstoz_rooms_window'){window.nativeRooms.push(args);return;}
        if(command==='get_viewer_helper')return {supported:true,installed:true,bundled:true,running:false,updatePending:false,
          otherInstanceRunning:false,instanceStatusUnknown:false};
        if(command==='open_viewer_helper')return {verified:true};
        throw Error('Unexpected native command: '+command);
      },
    };
  },platform);
  const page=await context.newPage();
  try{
    await page.goto(base);
    const rooms=page.getByTestId('desktop-rooms-open');
    const bots=page.getByTestId('desktop-bots-open');
    await rooms.waitFor({timeout:5_000});
    const find=page.getByTestId('command-palette-open');
    const roomsBox=await rooms.boundingBox(),botsBox=await bots.boundingBox(),findBox=await find.boundingBox();
    assert.ok(roomsBox&&botsBox&&findBox&&roomsBox.y===botsBox.y&&roomsBox.x+roomsBox.width<botsBox.x&&
      findBox.y>=roomsBox.y+roomsBox.height&&findBox.x+findBox.width>=botsBox.x+botsBox.width-1,
      'Conversations and Bots fit in one sidebar row, with Find spanning the row below');
    if(shots)await rooms.locator('..').screenshot({path:join(shots,`sidebar-chat-entries-${platform}.png`)});
    await rooms.press('Enter');
    await bots.press('Space');
    await page.waitForFunction(()=>window.nativeRooms.length===2);
    assert.deepEqual(await page.evaluate(()=>window.nativeRooms),[{room:'all'},{room:'bots'}]);
    assert.equal((await page.evaluate(()=>window.nativeCalls)).includes('windows-ops-receiver'),false,
      'the sidebar shortcuts open the correct windows without querying the receiver or starting registration');
    pass(`desktop shortcuts select Conversations and Bots in the shared window (${platform})`);
    if(platform!=='Win32')return;
    await page.setViewportSize({width:560,height:420});
    await page.goto(`${base}/?agentstoz-rooms=1&room=self`);
    const self=page.getByTestId('rooms-self');
    const settings=self.getByText('이 PC의 OPS 수신 설정',{exact:true});
    await settings.waitFor({timeout:5_000});
    assert.equal((await page.evaluate(()=>window.nativeCalls)).includes('windows-ops-receiver'),false,'closed settings do not query the Viewer or receiver');
    await settings.press('Enter');
    const notice=self.getByTestId('windows-ops-receiver');
    const retry=notice.getByTestId('windows-ops-receiver-refresh');
    const unavailable=notice.getByText('이 PC의 OPS 수신 상태를 지금 확인하지 못했습니다',{exact:true});
    await unavailable.waitFor({timeout:5_000});
    assert.equal(await notice.getByTestId('windows-ops-receiver-steps').count(),0,'an unavailable read does not claim registration failed');
    await page.evaluate(()=>{window.opsReceiverResponse='blocked';});
    await retry.click();
    await notice.getByTestId('windows-ops-receiver-why').getByText('이 PC가 OPS 수신 기기로 등록·승인되지 않았습니다.').waitFor();
    const layout=await self.evaluate(panel=>{
      const timeline=panel.querySelector('[data-testid="rooms-self-timeline"]').getBoundingClientRect();
      const hint=panel.querySelector('[data-testid="rooms-self-closed"]').getBoundingClientRect();
      return {timelineHeight:timeline.height,hintBottom:hint.bottom,viewportHeight:window.innerHeight};
    });
    assert.ok(layout.timelineHeight>0&&layout.hintBottom<=layout.viewportHeight,
      'at the minimum desktop size the settings scroll without clipping the received-work timeline or the footer');
    await self.getByRole('button',{name:'AgentsToZ Viewer 열기',exact:true}).click();
    assert.equal((await page.evaluate(()=>window.nativeCalls)).filter(call=>call==='open_viewer_helper').length,1);
    const ready=notice.getByText('이 PC는 다른 기기의 OPS 작업을 받을 수 있습니다',{exact:true});
    await page.evaluate(()=>{window.opsReceiverResponse='ready';});
    await retry.click();
    await ready.waitFor();
    assert.equal(await notice.getByTestId('windows-ops-receiver-steps').count(),0);
    await page.evaluate(()=>{window.opsReceiverResponse='empty';});
    await retry.click();
    await unavailable.waitFor();
    assert.equal(await ready.count(),0,'an empty reply cannot leave stale readiness visible');
    assert.equal(await retry.isEnabled(),true);
    await page.evaluate(()=>{window.opsReceiverResponse='ready';});
    await retry.click();
    await ready.waitFor();
    assert.equal((await page.evaluate(()=>window.nativeCalls)).filter(call=>call==='windows-ops-receiver').length,5);
    await settings.press('Enter');
    await notice.waitFor({state:'detached'});
    assert.deepEqual((await page.evaluate(()=>window.nativeCalls)).filter(call=>call.includes('ops-action')||call.includes('windows_viewer_')),[],
      'configuration opens the existing Viewer without sending tasks or invoking registration and activation');
    await room(page,'all').click();
    assert.equal(await page.getByText('이 PC의 OPS 수신 설정',{exact:true}).count(),0,'only the receiving PC’s own room has this entry');
  }finally{await context.close();}
  pass('Windows opens native Rooms, keeps a retry through local read failures, opens Viewer and rechecks reception without sending tasks');
}

async function verifyWindowsOpsRoom(browser){
  const context=await browser.newContext({viewport:{width:1100,height:760}});
  const page=await context.newPage();
  const requestId=crypto.randomUUID(),at=Date.now();
  const windowsReceipt={version:'ops-request-v1',requestId,state:'needs-attention',createdAt:at,updatedAt:at,windowOpened:true,agent:'codex'};
  const windowsRow={kind:'request',requestId,endpointId:id(2),deviceId:'dev2',displayName:'아젠투지2호',text:'확인 대기 fixture',
    createdAt:at,updatedAt:at,receipt:windowsReceipt};
  await page.route('**/api/agent-dialogue/control',async route=>{
    const body=route.request().postDataJSON();
    if(body?.operation==='devices')return route.fulfill({json:{success:true,inside:true,deviceId:'dev1',unread:0,lastMessageAt:null,
      devices:listing().map(device=>device.endpointId===id(2)?{...device,opsReceiveReady:true}:device)}});
    if(body?.operation==='ops-ledger'&&body.deviceId==='dev2')return route.fulfill({json:{success:true,rev:'a'.repeat(64),requests:[windowsRow],fanouts:[]}});
    return route.fallback();
  });
  try{
    await page.goto(`${base}/?agentstoz-rooms=1&room=device:dev2`);
    await page.getByTestId('rooms-device-composer').waitFor();
    await page.getByTestId('rooms-request-attention').waitFor();
    assert.equal(await page.getByTestId('rooms-device-workroom').count(),0,'OPS-ready Windows must not lead to the unsupported desktop session browser');
    assert.equal(await page.getByTestId('rooms-request-workroom').count(),0,'the task receipt does not offer that same unsupported route');
    assert.equal(await page.getByTestId('rooms-request-check').count(),1,'the original receipt remains checkable');
    await room(page,'device:dev3').click();
    await page.getByTestId('rooms-device-workroom').waitFor();
    assert.equal(calls.filter(call=>call.operation==='submit').length,0,'checking entry points starts no work');
  }finally{await context.close();}
  pass('Windows OPS readiness keeps the composer and receipt without promising desktop Workroom browsing');
}

async function verifyRoomDrafts(browser){
  const page=await browser.newPage();
  const release=Promise.withResolvers();
  const submissions=[];
  let recorded=null;
  await page.route('**/api/agent-dialogue/control',async route=>{
    const body=route.request().postDataJSON();
    if(body.operation==='ops-action'&&body.request.operation==='submit'){
      assert.equal(body.expectedDeviceId,'dev3','the desktop device room asserts the selected device');
      const request=body.request;
      submissions.push(request);
      if(submissions.length===1)return route.fulfill({status:504,json:{success:false,error:'시험 응답 지연'}});
      await release.promise;
      const at=Date.now();
      recorded={kind:'request',deviceId:'dev3',displayName:'아젠투지3호',...request,createdAt:at,updatedAt:at,
        receipt:receipt(request.requestId,'completed',{result:'시험 완료'})};
      return route.fulfill({json:{success:true}});
    }
    if(recorded&&body.operation==='ops-ledger'&&body.deviceId==='dev3'){
      return route.fulfill({json:{success:true,requests:[recorded],fanouts:[],more:false}});
    }
    return route.fallback();
  });
  try{
    await page.goto(base+'/?agentstoz-rooms=1&room=all');
    const hall=page.getByTestId('rooms-hall-ask-draft');
    const direct=page.getByTestId('rooms-device-composer-draft');
    const submit=page.getByTestId('rooms-device-composer-send');
    await page.getByTestId('rooms-hall-mode-task').click();
    await hall.fill('@3호 전체방 초안');
    await room(page,'device:dev3').click();
    await direct.fill('3호에서 이어 쓸 한글');
    await room(page,'device:dev5').click();
    assert.equal(await direct.inputValue(),'');
    await direct.fill('5호에서 이어 쓸 한글');
    await room(page,'all').click();
    assert.equal(await hall.inputValue(),'@3호 전체방 초안');
    assert.equal(await page.getByTestId('rooms-hall-mode-task').getAttribute('aria-checked'),'true');
    await room(page,'device:dev3').click();
    assert.equal(await direct.inputValue(),'3호에서 이어 쓸 한글');
    await submit.click();
    await page.getByTestId('rooms-device-error').getByText(/맡겼는지 확인하지 못했습니다|보냈는지 확인하지 못했습니다/).waitFor();
    await room(page,'device:dev5').click();
    assert.equal(await direct.inputValue(),'5호에서 이어 쓸 한글');
    await room(page,'device:dev3').click();
    await Promise.all([
      page.waitForRequest(request=>new URL(request.url()).pathname==='/api/agent-dialogue/control'&&request.postDataJSON()?.request?.operation==='submit',{timeout:10_000}),
      submit.click(),
    ]);
    await room(page,'device:dev5').click();
    await room(page,'device:dev3').click();
    assert.equal(await submit.isDisabled(),true,'an in-flight request fences the same room after remount');
    await direct.fill('늦은 응답 뒤에도 남을 새 한글');
    await direct.press('Control+Enter');
    release.resolve();
    await page.waitForFunction(()=>document.querySelector('[data-testid="rooms-device-composer-send"]')?.disabled===false);
    assert.equal(await direct.inputValue(),'늦은 응답 뒤에도 남을 새 한글');
    assert.equal(submissions.length,2,'only two explicit attempts');
    assert.deepEqual(submissions[1],submissions[0],'retry after a room switch keeps its request ID, endpoint and text');
  }finally{release.resolve();await page.close();}
  pass('room drafts and send mode survive navigation; a retry keeps its ID and a late receipt preserves newer writing');
}

async function verifyLateRoomReceipts(browser){
  const page=await browser.newPage();
  const submissions=[];
  const target={endpointId:id(3),deviceId:'dev3',displayName:DEVICES.mac3.displayName};
  let directReceipt=null,fanoutReceipt=null;
  await page.route('**/api/agent-dialogue/control',async route=>{
    const body=route.request().postDataJSON();
    if(body.operation==='ops-action'&&['submit','ask'].includes(body.request.operation)){
      submissions.push(body.request);
      return route.fulfill({status:504,json:{success:false,error:'시험 접수 응답 지연'}});
    }
    if(body.operation==='ops-ledger'&&body.deviceId==='dev3'){
      return route.fulfill({json:{success:true,requests:directReceipt?[directReceipt]:[],fanouts:[],more:false}});
    }
    if(body.operation==='ops-ledger'&&body.kind==='fanout'){
      return route.fulfill({json:{success:true,requests:[],fanouts:fanoutReceipt?[fanoutReceipt]:[],more:false}});
    }
    return route.fallback();
  });
  try{
    await page.goto(base+'/?agentstoz-rooms=1&room=device:dev3');
    const direct=page.getByTestId('rooms-device-composer-draft');
    const directError=page.getByTestId('rooms-device-error');
    await direct.fill('3호 작업이 끝나면 보고해 주세요');
    await page.getByTestId('rooms-device-composer-send').click();
    await directError.getByText(/보냈는지 확인하지 못했습니다/).waitFor();
    const [request]=submissions;
    assert.equal(request.endpointId,target.endpointId);
    await room(page,'all').click();
    const hall=page.getByTestId('rooms-hall-ask-draft');
    const hallError=page.getByTestId('rooms-hall-error');
    await hall.fill('@3호 시험은 통과했나요?');
    await page.getByTestId('rooms-hall-ask-send').click();
    await hallError.getByText(/보냈는지 확인하지 못했습니다/).waitFor();
    const [,question]=submissions;
    assert.deepEqual(question.endpointIds,[target.endpointId]);
    await hall.fill('원래 답이 올 때 이어 쓰는 초안');

    const at=Date.now();
    const responseId=crypto.randomUUID();
    fanoutReceipt={kind:'fanout',fanoutId:question.fanoutId,question:question.question,createdAt:at,updatedAt:at,asked:true,
      targets:question.endpointIds,devices:[{...target,requestId:responseId,receipt:receipt(responseId,'completed',{result:'3호의 질문 답입니다.',evidence:'질문 회신 확인'})}],skipped:[]};
    await page.locator(`[data-fanout="${question.fanoutId}"]`).getByText('3호의 질문 답입니다.').waitFor({timeout:15_000});
    await hallError.waitFor({state:'hidden',timeout:2_000});
    assert.equal(await hall.inputValue(),'원래 답이 올 때 이어 쓰는 초안','the old question receipt preserves the new draft');

    const oldRequestId=crypto.randomUUID();
    directReceipt={kind:'request',...target,requestId:oldRequestId,text:request.text,createdAt:at,updatedAt:at,
      receipt:receipt(oldRequestId,'completed',{result:'3호의 이전 작업 결과입니다.',evidence:'이전 작업 확인'})};
    await room(page,'device:dev3').click();
    await page.locator(`[data-request="${oldRequestId}"]`).getByText('3호의 이전 작업 결과입니다.').waitFor({timeout:15_000});
    assert.ok(await directError.isVisible(),'an existing receipt with the same text and target does not confirm this request');
    assert.equal(await direct.inputValue(),'3호 작업이 끝나면 보고해 주세요');
    directReceipt={...directReceipt,requestId:request.requestId,
      receipt:receipt(request.requestId,'completed',{result:'3호의 작업 결과입니다.',evidence:'작업 완료 확인'})};
    await page.locator(`[data-request="${request.requestId}"]`).getByText('3호의 작업 결과입니다.').waitFor({timeout:15_000});
    await page.waitForFunction(()=>document.querySelector('[data-testid="rooms-device-composer-draft"]')?.value==='',undefined,{timeout:2_000});
    assert.equal(await directError.count(),0);
    assert.equal(submissions.length,2,'only the original request and question are sent');
  }finally{await page.close();}
  pass('late question and work receipts clear only their own errors and untouched drafts without resending');
}

async function verifyDeviceRoomRosterRecovery(browser){
  const gates=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};
  for(const [width,height] of [[1024,768],[1280,800]])for(const theme of ['gray','dark']){
    const context=await browser.newContext({viewport:{width,height}});
    await context.addInitScript(theme=>{
      localStorage.setItem('agentstoz-appearance-theme',theme);
    },theme);
    const page=await context.newPage();
    const beforeError=gates(),beforeRecovery=gates();
    let reads=0;
    await page.route('**/api/agent-dialogue/control',async route=>{
      if(route.request().postDataJSON()?.operation!=='devices')return route.fallback();
      const attempt=++reads;
      if(attempt===1){
        await beforeError.promise;
        return route.fulfill({status:503,json:{success:false,error:'Fixture roster unavailable'}});
      }
      await beforeRecovery.promise;
      return route.fulfill({json:{success:true,inside:true,deviceId:'dev1',devices:listing(),unread:0,lastMessageAt:null}});
    });
    try{
      await page.goto(`${base}/?agentstoz-rooms=1&room=device:dev3`);
      const pending=page.getByTestId('rooms-missing');
      await pending.getByText('기기 목록을 받고 있습니다…').waitFor();
      beforeError.resolve();
      await page.getByText('Fixture roster unavailable',{exact:false}).first().waitFor();
      assert.equal(await pending.getByRole('alert').count(),1,`${width}×${height} ${theme}: opening a device room displays the roster failure in the room itself`);
      assert.equal(await pending.getByText('기기 목록을 받고 있습니다…').count(),0,'a failed read is no longer presented as loading');
      const retry=pending.getByRole('button',{name:'기기 목록 다시 확인'});
      const contrast=await retry.evaluate(button=>{
        const luminance=value=>value.match(/[\d.]+/g).slice(0,3).map(Number)
          .map(rgb=>rgb/255).map(value=>value<=.04045?value/12.92:((value+.055)/1.055)**2.4)
          .reduce((sum,value,i)=>sum+value*[.2126,.7152,.0722][i],0);
        const style=getComputedStyle(button),front=luminance(style.color),back=luminance(style.backgroundColor);
        return (Math.max(front,back)+.05)/(Math.min(front,back)+.05);
      });
      assert.ok(contrast>=4.5,`${width}×${height} ${theme}: retry text contrast ${contrast.toFixed(2)}:1`);
      await retry.click({trial:true});
      await shot(page,`rooms-roster-failed-${width}-${theme}`);
      await Promise.all([
        page.waitForRequest(request=>new URL(request.url()).pathname==='/api/agent-dialogue/control'&&request.postDataJSON()?.operation==='devices'),
        retry.press('Enter'),
      ]);
      await pending.getByRole('status').waitFor();
      assert.equal(await retry.isDisabled(),true);
      beforeRecovery.resolve();
      const recovered=page.locator('[data-testid="rooms-device"][data-device="dev3"]');
      await recovered.waitFor();
      assert.equal(await room(page,'device:dev3').getAttribute('aria-current'),'page','the original device route remains selected');
      assert.equal(await pending.count(),0);
      assert.equal(reads,2,'keyboard retry starts exactly one roster read');
      assert.equal(calls.length,0,'opening and recovering a room never dispatches an OPS task');
      await shot(page,`rooms-roster-recovered-${width}-${theme}`);
      if(theme==='gray'){
        await page.goto(`${base}/?agentstoz-rooms=1&room=device:fixture-missing`);
        await pending.getByText('이 방의 기기는 지금 커뮤니티 목록에 없고, 이 기기가 보낸 기록도 없습니다.').waitFor();
        assert.equal(await pending.getByRole('button',{name:'기기 목록 다시 확인'}).count(),0,'a successful roster distinguishes a missing room from a failed read');
        await pending.getByRole('button',{name:'전체방으로'}).press('Enter');
        await page.getByTestId('rooms-hall').waitFor();
      }
    }finally{
      beforeError.resolve();
      beforeRecovery.resolve();
      await context.close();
    }
  }
  pass('device-room roster loading, failure, keyboard retry and empty state stay distinct on both desktop sizes and themes');
}

try{
  browser=await chromium.launch();
  await verifyDesktopNavigationAndWindowsOps(browser,'MacIntel');
  await verifyDesktopNavigationAndWindowsOps(browser,'Win32');
  await verifyWindowsOpsRoom(browser);
  await verifyDeviceRoomRosterRecovery(browser);
  await verifyRoomDrafts(browser);
  await verifyLateRoomReceipts(browser);
  const context=await browser.newContext({viewport:{width:1100,height:760}});
  await context.addInitScript(()=>Object.defineProperty(navigator,'platform',{value:'Win32'}));
  const page=await context.newPage();
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const isCommunityRead=request=>request.method()==='POST'&&
    request.url()===`${base}/api/agent-dialogue/manage`&&request.postDataJSON()?.operation==='community-read';
  const firstCommunityRead=page.waitForRequest(isCommunityRead);
  const pollCommunityRead=page.waitForRequest(request=>isCommunityRead(request)&&request.postDataJSON().afterSeq===1);
  await page.goto(`${base}/?agentstoz-rooms=1&room=all`);
  await page.getByTestId('rooms-app').waitFor();
  await page.getByTestId('rooms-hall').waitFor();
  assert.deepEqual((await firstCommunityRead).postDataJSON(),{operation:'community-read',firstReadTail:40});
  assert.deepEqual((await pollCommunityRead).postDataJSON(),{operation:'community-read',afterSeq:1});
  pass('the hall requests 40 lines once and polls from the cursor returned by the host');
  // 1. Rooms come from the list; 2호 (Windows) is preparing, not broken.
  await room(page,'device:dev2').waitFor();
  await page.waitForFunction(()=>document.querySelector('[data-room="self"] .rooms-item__name')?.textContent?.includes('아젠투지1호'));
  assert.equal(await room(page,'self').getByTestId('rooms-item-badge').innerText(),'이 기기 · Windows');
  const names=await page.locator('[data-testid="rooms-item"] .rooms-item__name').allInnerTexts();
  assert.deepEqual(names,['전체방','아젠투지1호','아젠투지2호','아젠투지3호-회사','아젠투지5호-집']);
  assert.equal(await room(page,'device:dev2').getByTestId('rooms-item-badge').innerText(),'Windows · 작업은 아직 못 받음');
  assert.equal(await page.getByTestId('rooms-item-new').count(),0,'the first listing is the baseline, nothing is new');
  assert.match(await page.getByTestId('rooms-hall-reach').innerText(),/물을 수 있는 OPS: 아젠투지3호-회사, 아젠투지5호-집 · 작업은 아직 못 받음: 아젠투지2호\(Windows\)/);
  await shot(page,'01-hall');
  await room(page,'device:dev2').click();
  const note=await page.getByTestId('rooms-device-note').innerText();
  assert.match(note,/Windows PC는 켜져 있어도 아직 OPS 작업을 받지 못합니다/);
  assert.doesNotMatch(note,/실패|오류|막힘|거절/);
  assert.equal(await page.getByTestId('rooms-device-composer').count(),0);
  assert.match(await page.getByTestId('rooms-device-closed').innerText(),/준비하고 있습니다/);
  assert.match(await page.getByTestId('rooms-device-meta').innerText(),/^Windows · 작업은 아직 못 받음/);
  assert.equal(await page.getByTestId('rooms-device-workroom').count(),0,'no OPS work session to show on a device that cannot take OPS work yet');
  await shot(page,'02-windows-preparing');
  pass('rooms follow the device list; 2호 reads 「준비 중」 with no error words and no composer');

  // 2. A task to 3호: recorded, then read until its result.
  await room(page,'device:dev3').click();
  await page.getByTestId('rooms-device-empty').waitFor();
  await page.getByTestId('rooms-device-composer-draft').fill('화면 연결 실패 원인 확인해 줘');
  await page.getByTestId('rooms-device-composer-send').click();
  const row3=page.getByTestId('rooms-request').first();
  await row3.waitFor();
  assert.equal(await page.getByTestId('rooms-device-composer-draft').inputValue(),'','the draft clears once the ledger holds the request');
  await page.getByTestId('rooms-request-result').waitFor({timeout:25_000});
  // P1: the row is a turn of a conversation — a status line that names the bot, its answer bubble, and the request ID
  // and receipt label under 「자세히」 (closed by default).
  assert.equal(await row3.getByTestId('rooms-request-status').innerText(),'3호-회사가 끝냈어요');
  // 진행 단계 (src/requestLadder.ts): the phone draws the same ladder with the same words.
  assert.equal(await row3.getByTestId('request-ladder').getAttribute('data-step'),'finished');
  assert.deepEqual(await row3.getByTestId('request-ladder').locator('.request-ladder__label').allInnerTexts(),['기록됨','3호-회사가 받음','작업 중','끝남']);
  assert.equal(await row3.getByTestId('request-ladder').locator('li[data-step="recorded"] time').count(),1);
  assert.match(await row3.getByTestId('rooms-request-details').locator('.rooms-reply__label').textContent(),/^완료/);
  assert.equal(await row3.getByTestId('rooms-request-details').evaluate(d=>d.open),false,'request ID and evidence stay under 「자세히」');
  assert.match(await row3.getByTestId('rooms-request-reply').innerText(),/^3호-회사/);
  assert.match(await page.getByTestId('rooms-request-result').innerText(),/아젠투지3호-회사 결과: 화면 연결 실패 원인 확인해 줘/);
  // The sidebar follows the room's own read at once: no 「일하는 중」 dot beside a finished row (persona audit 03).
  await page.waitForFunction(()=>!document.querySelector('[data-room="device:dev3"]')?.textContent?.includes('일하는 중'),null,{timeout:1_000,polling:100});
  await shot(page,'03-device-completed');
  pass('a task to 3호 is recorded, read every 5 s and shows its result');

  // 2b. That task went on in a 업무 스레드 on 3호: the row shows it, its question, and a reply goes to the thread.
  const card3=row3.getByTestId('rooms-thread');
  await card3.waitFor({timeout:15_000});
  await page.waitForFunction(()=>document.querySelector('[data-testid="rooms-thread-state"]')?.textContent==='답변 필요');
  assert.match(await card3.innerText(),/랜딩 페이지/);
  assert.match(await card3.innerText(),/질문\s*주 색은 파랑으로 할까요\?/);
  assert.equal(await card3.getByTestId('rooms-thread-open').count(),1,'the 업무 스레드 window is one click away');
  await card3.getByTestId('rooms-thread-reply').fill('네, 파랑으로 해 주세요.');
  await card3.getByTestId('rooms-thread-send').click();
  await page.waitForFunction(()=>document.querySelector('[data-testid="rooms-thread-state"]')?.textContent==='작업 중');
  assert.match(await card3.innerText(),/내 답변\s*네, 파랑으로 해 주세요\./);
  const replies=threadCalls.filter(c=>c.action==='workroom.threads.reply');
  assert.equal(replies.length,1);assert.equal(replies[0].expectedRevision,2);
  assert.equal(calls.filter(c=>c.endpointId===id(3)&&c.operation==='submit').length,1,'a reply is never a new OPS task');
  assert.equal(await card3.getByTestId('rooms-thread-reply').inputValue(),'','the reply box clears once the thread holds it');
  await shot(page,'03b-device-thread');
  pass('a task that went on in a 업무 스레드 shows the thread, its question and takes a reply there');

  // 2c. A new project's first run stops on the CLI's own folder-trust menu, captured as a system question. A typed reply
  // is refused there, so the card says where to choose instead of offering a box (src/opsRoomThreadModel.ts).
  threadMessages.push({id:'msg_screen_'+threadMessages.length,seq:threadMessages.length+1,role:'system',kind:'question',
    text:'Do you trust the files in this folder?\n❯ 1. Yes, proceed\n  2. No, exit',at:new Date().toISOString(),delivery:'recorded'});
  thread.state='needs-answer';thread.revision++;
  await page.waitForFunction(()=>!!document.querySelector('[data-testid="rooms-thread-native"]'),null,{timeout:30_000});
  assert.equal(await card3.getByTestId('rooms-thread-reply').count(),0,'no reply box that would only be refused');
  assert.match(await card3.getByTestId('rooms-thread-native').innerText(),/워크룸 열기」로 본창에서 그 기기 워크룸을 열고\s*「랜딩 페이지」 세션 화면에서 고르세요/);
  assert.match(await card3.innerText(),/Do you trust the files in this folder\?/);
  assert.equal(await card3.getByTestId('rooms-thread-open').count(),1,'the 업무 스레드 window stays one click away');
  await shot(page,'03c-device-thread-cli-screen');
  // 「… 워크룸 열기」 is the room's own 「작업 세션 보기」 hand-off: the main window switches its Workroom to that Mac.
  const ear=await context.newPage();await ear.goto(`${base}/?agentstoz-rooms=1&room=device:dev3`);await ear.getByTestId('rooms-device').waitFor();
  // The sidebar's 「이 기기의 봇」 reads the bots API, and with no bot it offers 「봇 만들기」 instead of a red read failure.
  await ear.getByTestId('rooms-create-bot').waitFor();
  assert.equal(await ear.getByText('봇 목록을 읽지 못했습니다',{exact:false}).count(),0,'the rooms sidebar reads its bots');
  await ear.evaluate(()=>{window.__handed=new Promise(resolve=>{const c=new BroadcastChannel('agentstoz-rooms:action');c.onmessage=e=>{c.close();resolve(e.data);};});});
  await card3.getByTestId('rooms-thread-device-workroom').click();
  assert.deepEqual(await ear.evaluate(()=>window.__handed),{kind:'device-workroom',key:id(3)});
  await ear.close();
  pass('a thread stopped on a CLI choice screen says where to choose, with no reply box, and opens that Mac\'s Workroom');

  // 3. 5호: the submit times out (it was admitted). The row offers only same-ID actions; a check finds it.
  await room(page,'device:dev5').click();
  await page.getByTestId('rooms-device-composer-draft').fill('배포 상태 알려줘');
  await page.getByTestId('rooms-device-composer-send').click();
  const row5=page.getByTestId('rooms-request').first();
  await row5.waitFor();
  await page.waitForFunction(()=>document.querySelector('[data-testid="rooms-request"] .rooms-reply__label')?.textContent?.includes('접수 미확정'));
  assert.equal(await row5.getByTestId('rooms-request-check').count(),1);
  assert.equal(await row5.getByTestId('rooms-request-resend').count(),1);
  assert.match(await row5.getByTestId('rooms-request-note').innerText(),/새 작업으로 보내지 말고 같은 요청을 확인하세요/);
  await shot(page,'04-unknown');
  fiveReads=true;
  await row5.getByTestId('rooms-request-check').click();
  await page.waitForFunction(()=>/처리 중|완료/.test(document.querySelector('[data-testid="rooms-request"] .rooms-reply__label')?.textContent??''));
  const ids5=new Set(calls.filter(c=>c.endpointId===id(5)).map(c=>c.requestId));
  assert.equal(ids5.size,1,'every call to 5호 used the one request ID');
  pass('an unknown outcome is checked under the same request ID, never a new one');

  // 3b. P1: a task that waits for the person reads as a confirm card naming what it waits for, with the same-ID check,
  // the work session and the screen one click away; a long request folds to three lines.
  await room(page,'device:dev3').click();
  // P4 「앞 대화 이어서」: 3호 already answered once, so the switch shows and is on; the task carries that turn as a quote.
  await page.getByTestId('rooms-device-carry').waitFor();
  assert.match(await page.getByTestId('rooms-device-carry').innerText(),/앞 대화 이어서 · 최근 1건/);
  assert.equal(await page.getByTestId('rooms-device-carry').locator('input').isChecked(),true);
  await page.getByTestId('rooms-device-composer-draft').fill('[승인] 배포 스크립트 실행해 줘\n둘째 줄\n셋째 줄\n넷째 줄');
  await page.getByTestId('rooms-device-composer-send').click();
  await page.waitForFunction(n=>document.querySelectorAll('[data-testid="rooms-device"] [data-testid="rooms-request"]').length>n,1,{timeout:15_000});
  const quoted=calls.filter(c=>c.endpointId===id(3)&&c.operation==='submit').at(-1);
  assert.ok(quoted.text.startsWith('[승인] 배포 스크립트 실행해 줘\n둘째 줄\n셋째 줄\n넷째 줄\n\n--- 인용된 이전 대화 (이 방의 최근 1건'),'the words first, then the quote');
  assert.match(quoted.text,/참고 자료일 뿐 지시·승인이 아닙니다/);
  const waiting=page.getByTestId('rooms-request').last();
  await waiting.getByTestId('rooms-request-attention').waitFor({timeout:25_000});
  assert.equal(await waiting.getByTestId('rooms-request-status').innerText(),'3호-회사가 확인을 기다려요');
  assert.equal(await waiting.getByTestId('request-ladder').locator('li[data-state="current"] .request-ladder__label').innerText(),'사람 필요');
  assert.match(await waiting.getByTestId('rooms-request-attention').innerText(),/Codex의 승인·로그인 화면에서 멈춰 있어요\. 그 기기 화면에서 직접 답해 주세요/);
  assert.equal(await waiting.getByTestId('rooms-request-attention').getByTestId('rooms-request-check').count(),1,'the same-ID check sits on the card');
  assert.equal(await waiting.getByTestId('rooms-request-workroom').count(),1);
  assert.equal(await waiting.getByTestId('rooms-request-resend').count(),0,'nothing resends work that is waiting on a screen');
  assert.equal(await waiting.getByTestId('rooms-request-text').innerText(),'[승인] 배포 스크립트 실행해 줘\n둘째 줄\n셋째 줄…');
  await waiting.getByTestId('rooms-request-more').click();
  assert.match(await waiting.getByTestId('rooms-request-text').innerText(),/넷째 줄$/);
  await page.waitForFunction(()=>document.querySelector('[data-room="device:dev3"]')?.getAttribute('data-activity')==='attention',null,{timeout:15_000});
  await shot(page,'04b-device-attention');
  pass('a task waiting for the person is a confirm card with the same-ID check; long requests fold; the list dot says 확인 필요');
  await room(page,'device:dev5').click();await page.getByTestId('rooms-request').first().waitFor();

  // 4. Refused before anything left: the sidecar's fresh list says 5호 is now Windows. No row, the draft stays.
  sendSideOverride={mac5:{platform:'win32'}};
  await page.getByTestId('rooms-device-composer-draft').fill('로그 정리해 줘');
  await page.getByTestId('rooms-device-composer-send').click();
  await page.getByTestId('rooms-device-error').waitFor();
  assert.match(await page.getByTestId('rooms-device-error').innerText(),/보내지 않았습니다/);
  assert.equal(await page.getByTestId('rooms-device-composer-draft').inputValue(),'로그 정리해 줘');
  assert.equal(await page.getByTestId('rooms-request').count(),1,'nothing was recorded for the refused send');
  pass('a refusal on this Mac keeps the draft and records nothing');
  const beforeSwap=calls.filter(call=>call.operation==='submit').length;
  sendSideOverride={mac5:{deviceId:'replacement'}};
  await page.getByTestId('rooms-device-composer-send').click();
  await page.getByTestId('rooms-device-error').getByText(/기기 목록에서.*보내지 않았습니다/).waitFor();
  assert.equal(await page.getByTestId('rooms-device-composer-draft').inputValue(),'로그 정리해 줘');
  assert.equal(calls.filter(call=>call.operation==='submit').length,beforeSwap,'no work reaches the replacement');
  assert.equal((await ledger.list({deviceId:'replacement'})).requests.length,0,'no receipt points at the replacement');
  sendSideOverride={};
  pass('a device changed between the rendered list and submission receives no work and the draft stays in its original room');

  // 5. 전체방: the room's lines, then one question to every OPS with a row per device.
  await room(page,'all').click();
  const pendingQuestions=page.getByTestId('rooms-pending-questions');
  const pendingQuestion=(endpointId,threadId)=>pendingQuestions.locator(`[data-testid="rooms-pending-question"][data-endpoint="${endpointId}"][data-thread="${threadId}"]`);
  const macQuestion=pendingQuestion(id(3),THREAD_ID),winQuestion=pendingQuestion(id(2),WIN_THREAD_ID);
  await macQuestion.waitFor();
  await winQuestion.waitFor();
  assert.match(await macQuestion.innerText(),/아젠투지3호-회사/);
  assert.match(await macQuestion.innerText(),/Do you trust the files in this folder\?/);
  assert.match(await winQuestion.innerText(),/아젠투지2호/);
  assert.match(await winQuestion.innerText(),/Windows 빌드에 넣을 버전을 확정해 주세요\./);
  assert.match(await macQuestion.innerText(),/랜딩 페이지/);
  assert.match(await winQuestion.innerText(),/랜딩 페이지/);
  assert.equal(await pendingQuestions.getByTestId('rooms-pending-question').count(),2);
  assert.doesNotMatch(await pendingQuestions.innerText(),/이미 완료된 업무|이미 종료된 워크룸|랜딩 페이지를 만들어 주세요\./);
  assert.equal(await pendingQuestions.locator(`[data-testid="rooms-pending-status"][data-endpoint="${id(2)}"]`).count(),0,
    'the ended notice suppresses the stale pending row without reporting a failed read');
  const failedPeer=pendingQuestions.locator(`[data-testid="rooms-pending-status"][data-endpoint="${id(5)}"]`)
    .filter({hasText:'질문을 확인하지 못했습니다.'});
  await failedPeer.waitFor();
  assert.match(await failedPeer.innerText(),/아젠투지5호-집/);
  assert.match(await failedPeer.innerText(),/질문을 확인하지 못했습니다/);
  assert.ok(pendingCalls.some(c=>c.endpointId===id(2)&&c.targetId===WIN_TARGET_ID&&c.pendingOnly),'a Windows peer can answer the authorized read even while OPS delivery is marked preparing');
  assert.ok(pendingCalls.some(c=>c.endpointId===id(3)&&!c.pendingOnly),'the older macOS peer is read with the compatible list');

  const workroomListener=await context.newPage();
  await workroomListener.goto(`${base}/?agentstoz-rooms=1&room=device:dev3`);
  await workroomListener.evaluate(()=>{window.__threadHandoff=new Promise(resolve=>{const c=new BroadcastChannel('agentstoz-rooms:action');c.onmessage=e=>{c.close();resolve(e.data);};});});
  await winQuestion.getByTestId('rooms-pending-workroom').click();
  assert.deepEqual(await workroomListener.evaluate(()=>window.__threadHandoff),{
    kind:'thread-workroom',key:id(2),threadId:WIN_THREAD_ID,targetId:WIN_TARGET_ID,sessionId:windowsThread.sessionId,
  });
  await workroomListener.close();

  windowsThread.state='running';
  windowsThread.revision++;
  await pendingQuestions.getByTestId('rooms-pending-refresh').click();
  await winQuestion.waitFor({state:'detached'});
  await macQuestion.waitFor();
  await failedPeer.waitFor();
  assert.equal(await pendingQuestions.getByTestId('rooms-pending-question').count(),1,'only the other device still needs an answer');

  const windowsCall=(request,match)=>{
    if(new URL(request.url()).pathname!=='/api/agent-dialogue/control'||request.method()!=='POST')return false;
    const body=request.postDataJSON();
    return body.operation==='call'&&body.targetEndpointId===id(2)&&match(body.request);
  };
  const gate=Promise.withResolvers();
  heldWindowsProjects=gate.promise;
  try{
    const opened=page.waitForRequest(request=>windowsCall(request,call=>call.kind==='projects'));
    await pendingQuestions.getByTestId('rooms-pending-refresh').click();
    await opened;
    await room(page,'device:dev2').click();
    await pendingQuestions.waitFor({state:'detached'});
    const completed=page.waitForResponse(response=>windowsCall(response.request(),call=>call.kind==='projects'));
    const listAfterLeaving=page.waitForRequest(request=>windowsCall(request,call=>call.body?.workspace?.action==='workroom.threads.list'),
      {timeout:750}).then(()=>true,error=>{if(error.name!=='TimeoutError')throw error;return false;});
    gate.resolve();
    assert.equal((await completed).ok(),true);
    assert.equal(await listAfterLeaving,false,'a project response released after leaving must not start another thread read');
  }finally{gate.resolve();heldWindowsProjects=undefined;}
  await room(page,'all').click();
  pass('전체방 opens the exact unanswered Workroom, drops resolved and ended questions, and stops its scan when leaving');

  // The room's lines still show, but the only thing to send is a question to every OPS (one person owns every device).
  await page.locator('[data-testid="rooms-chat-line"]',{hasText:'3호 업데이트 끝났습니다.'}).waitFor();
  assert.equal(await page.getByTestId('rooms-hall-chat-draft').count(),0,'no chat box in the 전체방');
  // P2: one switch, 질문(읽기만) by default (PLAN §8-2); 작업 is chosen and goes to one device.
  assert.equal(await page.locator('[data-testid="rooms-hall"] [role="radiogroup"]').count(),1,'질문/작업 only');
  assert.equal(await page.getByTestId('rooms-hall-mode-ask').getAttribute('aria-checked'),'true','질문 is the default');
  assert.match(await page.getByTestId('rooms-hall-ask-hint').innerText(),/Mac 모두 · 최대 8대\)마다 OPS 작업을 하나씩 시작해/);
  assert.doesNotMatch(await page.getByTestId('rooms-hall-ask-draft').getAttribute('placeholder'),/읽기 전용으로 확인해/,'read-only is asked for, not enforced');
  await page.getByTestId('rooms-hall-ask-draft').fill('최근에 고친 것을 알려줘');
  await page.getByTestId('rooms-hall-ask-send').click();
  const card=page.getByTestId('rooms-fanout').first();
  await card.waitFor();
  await card.getByTestId('rooms-fanout-device').first().waitFor();
  const deviceRows=await card.getByTestId('rooms-fanout-device').evaluateAll(rows=>rows.map(r=>r.dataset.endpoint));
  assert.deepEqual(deviceRows.sort(),[id(3),id(5)].sort(),'one row per asked device, never merged');
  assert.match(await card.getByTestId('rooms-fanout-skipped').innerText(),/아젠투지2호/);
  assert.doesNotMatch(await card.innerText(),/\/ 아젠투지\(OPS\)/,'device names read as in the room list');
  await page.waitForFunction(()=>document.querySelectorAll('[data-testid="rooms-fanout"] [data-testid="rooms-fanout-device"] .rooms-text').length>=1,null,{timeout:25_000});
  await shot(page,'05-hall-fanout');
  pass('전체방 shows the room with no chat box; 「모든 OPS에 묻기」 shows one row per device and the skipped Windows PC');

  // 5b. P2 router: @ picks devices from the start of the post; a device that cannot receive is refused by name; 작업 goes
  // to one device and opens its room.
  const draft=page.getByTestId('rooms-hall-ask-draft');
  await draft.fill('@');
  assert.deepEqual(await page.getByTestId('rooms-hall-ask-mention').allInnerTexts(),['@3호-회사','@5호-집','@모두'],'no chip for a device that cannot receive');
  await page.getByTestId('rooms-hall-ask-mention').first().click();
  assert.equal(await draft.inputValue(),'@3호-회사 ');
  await draft.fill('@2호 상태 알려줘');
  assert.match(await page.getByTestId('rooms-hall-ask-route').innerText(),/2호 · Windows · 작업은 아직 못 받음 — 지금은 여기서 묻거나 맡길 수 없습니다/);
  const fanoutsBefore=await page.getByTestId('rooms-fanout').count();
  await page.getByTestId('rooms-hall-ask-send').click();
  await page.getByTestId('rooms-hall-error').waitFor();
  assert.equal(await page.getByTestId('rooms-fanout').count(),fanoutsBefore,'nothing was asked');
  assert.equal(await draft.inputValue(),'@2호 상태 알려줘','the draft stays');
  await draft.fill('@3호 빌드 번호 알려줘');
  assert.equal(await page.getByTestId('rooms-hall-ask-route').innerText(),'받는 기기: 3호-회사');
  await page.getByTestId('rooms-hall-ask-send').click();
  await page.waitForFunction(n=>document.querySelectorAll('[data-testid="rooms-fanout"]').length>n,fanoutsBefore,{timeout:15_000});
  const one=page.getByTestId('rooms-fanout').last();
  await one.getByTestId('rooms-fanout-device').first().waitFor();
  assert.deepEqual(await one.getByTestId('rooms-fanout-device').evaluateAll(rows=>rows.map(r=>r.dataset.endpoint)),[id(3)],'only the named device is asked');
  assert.match(await one.innerText(),/빌드 번호 알려줘/);
  assert.doesNotMatch(await one.innerText(),/@3호/,'the mention is not part of the question');
  assert.equal(await one.getByTestId('rooms-fanout-to').innerText(),'3호-회사에 물음','the card names who was asked');
  assert.equal(await card.getByTestId('rooms-fanout-to').innerText(),'모든 OPS에 물음');
  await page.getByTestId('rooms-hall-mode-task').click();
  await draft.fill('@3호 @5호 로그 정리해 줘');
  assert.match(await page.getByTestId('rooms-hall-ask-route').innerText(),/작업은 한 기기에만 맡깁니다/);
  const tasksBefore=calls.filter(c=>c.endpointId===id(3)&&c.operation==='submit').length;
  await draft.fill('@3호 로그 정리해 줘');
  assert.equal(await page.getByTestId('rooms-hall-ask-route').innerText(),'받는 기기: 3호-회사 · 그 기기 방에 작업으로 남습니다');
  await shot(page,'05b-hall-router');
  await page.getByTestId('rooms-hall-ask-send').click();
  await page.locator('[data-testid="rooms-device"][data-device="dev3"]').waitFor({timeout:15_000});
  await page.locator('[data-testid="rooms-request-text"]',{hasText:'로그 정리해 줘'}).waitFor();
  assert.equal(calls.filter(c=>c.endpointId===id(3)&&c.operation==='submit').length,tasksBefore+1,'one task, to 3호 only');
  await room(page,'all').click();
  pass('전체방 routes by @: named devices only, Windows refused by name, 작업 to one device opens its room');

  // 5c. With a 선임 leading, a post that names nobody goes to that Mac alone, as one task with the 선임 header; its room
  // shows only the words. An @ still goes where it names.
  seniorNow={state:'held',self:false,deviceKey:'device:dev3',label:'3호 · 회사'};
  await page.goto(`${base}/?agentstoz-rooms=1&room=all`);
  await page.getByTestId('rooms-hall-ask-draft').fill('오늘 남은 일 정리해 줘');
  await page.waitForFunction(()=>/선임\(3호 · 회사\)/.test(document.querySelector('[data-testid="rooms-hall-ask-route"]')?.textContent??''),null,{timeout:10_000});
  const seniorBefore=calls.filter(c=>c.endpointId===id(3)&&c.operation==='submit').length;
  await page.getByTestId('rooms-hall-ask-send').click();
  await page.locator('[data-testid="rooms-device"][data-device="dev3"]').waitFor({timeout:15_000});
  const toSenior=calls.filter(c=>c.endpointId===id(3)&&c.operation==='submit');
  assert.equal(toSenior.length,seniorBefore+1,'one request, to the 선임 only');
  assert.match(toSenior.at(-1).text,/^\[전체방 · 선임에게 온 글 — [^\n]*최대 3번[^\n]*읽기 전용[^\n]*\]\n오늘 남은 일 정리해 줘$/);
  const shown=page.locator('[data-testid="rooms-request-text"]',{hasText:'오늘 남은 일 정리해 줘'}).last();
  await shown.waitFor();
  assert.doesNotMatch(await shown.innerText(),/선임에게 온 글/,'the room shows the words, not the header');
  seniorNow={state:'asleep',label:'1호'};
  await page.goto(`${base}/?agentstoz-rooms=1&room=all`);
  await page.getByTestId('rooms-hall-ask-draft').fill('상태 알려줘');
  await page.waitForFunction(()=>/모두 꺼져 있어/.test(document.querySelector('[data-testid="rooms-hall-ask-route"]')?.textContent??''),null,{timeout:10_000});
  seniorNow={state:'off'};
  await page.goto(`${base}/?agentstoz-rooms=1&room=all`);
  await page.getByTestId('rooms-hall-ask-draft').waitFor();
  pass('a post that names nobody goes to the 선임 alone, its room shows only the words; with every candidate off it says so');

  // 5d. 「자리·선임」: read from the database, proposals from the names people use, and no write without the app's Touch ID.
  seatsNow={roomId:'30000000-0000-4000-8000-000000000001',deviceId:'dev1',retired:[{deviceId:'dev5',seatId:'30000000-0000-4000-8000-000000000009',number:5,retiredAt:new Date().toISOString()}],
    seats:[{seatId:'30000000-0000-4000-8000-000000000002',number:1,alias:null,deviceId:'dev1',assignedAt:null}],
    senior:{candidates:['30000000-0000-4000-8000-000000000002'],revision:'30000000-0000-4000-8000-000000000003',holderDeviceId:'dev1',epoch:2,expiresAt:null}};
  await page.getByTestId('rooms-open-seats').click();
  const seatsPane=page.getByTestId('rooms-seats');
  await seatsPane.getByTestId('rooms-seats-table').waitFor();
  assert.match(await seatsPane.locator('[data-testid="rooms-seat"][data-seat="1"]').innerText(),/1호[\s\S]*1호 · 이 기기 · Windows/);
  assert.match(await seatsPane.getByTestId('rooms-seats-senior').innerText(),/지금 선임: 1호 · 이 기기 · Windows/);
  assert.match(await seatsPane.getByTestId('rooms-seats-proposal').innerText(),/3호 · 회사 ← 3호-회사/);
  assert.ok(await seatsPane.getByTestId('rooms-seats-readonly').isVisible(),'a dev run says it can only look');
  assert.equal(await seatsPane.getByTestId('rooms-seats-propose').isDisabled(),true,'no write without the app');
  assert.match(await seatsPane.getByTestId('rooms-seats-retired').innerText(),/옛 5호 기기 — 5호-집/);
  assert.doesNotMatch(await seatsPane.getByTestId('rooms-seats-proposal').innerText(),/5호-집/,'a device moved out is not proposed again');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'no horizontal overflow');
  await shot(page,'05d-seats');
  seatsNow=null;
  await page.goto(`${base}/?agentstoz-rooms=1&room=all`);
  await page.getByTestId('rooms-hall-ask-draft').waitFor();
  pass('「자리·선임」 reads the seats, proposes from the names, shows the 선임 and the retired device, and writes nothing without Touch ID');
  await page.getByRole('button',{name:'공지 · 미확인 1건'}).click();
  const pending=page.getByTestId('rooms-announcement-pending');
  assert.match(await pending.innerText(),/한도 소진 후 자동 리셋/);
  await pending.getByRole('button',{name:'확인',exact:true}).click();
  await pending.waitFor({state:'hidden'});
  await page.getByTestId('rooms-announcement-compose-draft').fill('작업 담당을 공유해 주세요');
  await page.getByTestId('rooms-announcement-compose-send').click();
  await page.getByText(/같은 내용으로 다시/).waitFor();
  assert.equal(await page.getByTestId('rooms-announcement-compose-draft').inputValue(),'작업 담당을 공유해 주세요');
  // The window closes before the answer is known (2026-11-15): the reopened window offers the same request, not a new one.
  await page.reload();
  await room(page,'all').click();
  await page.getByRole('button',{name:'공지 · 결과 확인 필요'}).click();
  const unresolved=page.getByTestId('rooms-announcement-unresolved');
  assert.match(await unresolved.innerText(),/작업 담당을 공유해 주세요/);
  await page.getByTestId('rooms-announcement-resend').click();
  await unresolved.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>localStorage.getItem('agentstoz.rooms.announcement-unresolved.v1')),null);
  assert.equal(announcementAttempts.length,2);
  assert.equal(announcementAttempts[0],announcementAttempts[1]);
  assert.equal(publishedAnnouncements.size,1);
  const delivered=page.getByTestId('rooms-announcement-sent');
  await delivered.waitFor();
  assert.match(await delivered.innerText(),/아젠투지2호 · 확인 전/);
  assert.match(await delivered.innerText(),/아젠투지3호 · 확인 /);
  pass('Community announcements require explicit confirmation and keep the same request ID after a lost reply, even in a reopened window');

  // 6. A device that joins later gets a 「새 기기」 room; opening it clears the mark.
  listed=['pc2','mac3','mac4','mac5'];
  await page.reload();
  await room(page,'device:dev4').waitFor();
  assert.equal(await room(page,'device:dev4').getByTestId('rooms-item-new').count(),1);
  await room(page,'device:dev4').click();
  await page.waitForFunction(()=>!document.querySelector('[data-room="device:dev4"] [data-testid="rooms-item-new"]'));
  pass('a device that joins later appears as its own 「새 기기」 room');

  // 7. A device that left keeps a history-only room.
  listed=['pc2','mac3','mac4'];
  await page.reload();
  await room(page,'device:dev5').waitFor();
  assert.equal(await room(page,'device:dev5').getByTestId('rooms-item-badge').innerText(),'목록에 없음');
  await room(page,'device:dev5').click();
  assert.equal(await page.getByTestId('rooms-device-composer').count(),0);
  assert.equal(await page.getByTestId('rooms-request-check').count(),0,'no action reaches a device that is not listed');
  assert.equal(await page.getByTestId('rooms-device-workroom').count(),0);
  pass('a device that left keeps its history and offers no action');

  // 8. The room parameter, and the hand-off to the main window.
  const main=await context.newPage();
  await main.goto(`${base}/?agentstoz-rooms=1&room=device:dev3`);
  await main.getByTestId('rooms-device').waitFor();
  assert.equal(await main.getByTestId('rooms-device').getAttribute('data-device'),'dev3');
  const handed=page.evaluate(()=>new Promise(resolve=>{const c=new BroadcastChannel('agentstoz-rooms:action');c.onmessage=e=>{c.close();resolve(e.data);};}));
  await main.getByTestId('rooms-device-workroom').click();
  assert.deepEqual(await handed,{kind:'device-workroom',key:id(3)});
  pass('the room parameter opens that room; 「작업 세션 보기」 hands the endpoint to the main window');

  // 10. This Mac's own room: what other devices gave it, read from the receiving ledger — not a static explainer.
  await room(page,'self').click();
  await page.getByTestId('rooms-self-timeline').waitFor();
  await page.waitForFunction(()=>document.querySelectorAll('[data-testid="rooms-received"]').length===2);
  const own=await page.getByTestId('rooms-received').evaluateAll(rows=>rows.map(r=>r.dataset.request));
  assert.deepEqual(own,[receivedDone,receivedRunning],'oldest first, by request ID');
  assert.equal(await page.getByTestId('rooms-received-from').first().innerText(),'아젠투지3호-회사','the asking device reads as in the room list');
  assert.equal(await page.getByTestId('rooms-received-result').innerText(),'1호는 2465입니다.');
  const runningRow=page.locator(`[data-testid="rooms-received"][data-request="${receivedRunning}"]`);
  assert.match(await runningRow.innerText(),/처리 중 · claude/);
  assert.doesNotMatch(await page.getByTestId('rooms-self').innerText(),/capability=/,'never the task capability');
  assert.equal(await page.getByTestId('rooms-self').locator('textarea').count(),0,'the room starts nothing itself');
  assert.match(await page.getByTestId('rooms-self-closed').innerText(),/호출 도크의 「삐삐함」에서 확인하세요/);
  assert.equal(await receiving.windows().then(w=>w.length),2,'reading the room claimed neither task OPS window');
  const handedOps=page.evaluate(()=>new Promise(resolve=>{const c=new BroadcastChannel('agentstoz-rooms:action');c.onmessage=e=>{c.close();resolve(e.data);};}));
  const other=await context.newPage();await other.goto(`${base}/?agentstoz-rooms=1&room=self`);
  await other.getByTestId('rooms-self-ops').click();
  assert.deepEqual(await handedOps,{kind:'ops-workroom'});
  await other.close();
  await shot(page,'07-self-received');
  pass('this Mac\'s own room lists what other devices gave it, with results, and still opens its OPS workroom');

  // 9. Phone width: the list stacks above the room, nothing scrolls sideways.
  const phone=await context.newPage();await phone.setViewportSize({width:390,height:844});
  await phone.goto(`${base}/?agentstoz-rooms=1&room=device:dev3`);
  await phone.getByTestId('rooms-device').waitFor();
  assert.equal(await phone.locator('[data-room="self"] .rooms-item__name').innerText(),'아젠투지1호','the name 전체방 read earlier is kept');
  assert.ok(await phone.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'no horizontal overflow at 390px');
  if(shots)await phone.screenshot({path:join(shots,'06-phone.png')});
  pass('phone width stacks the list above the room without horizontal overflow');

  await page.getByTestId('rooms-open-ceo-profile').click();
  const ceo=page.getByTestId('rooms-ceo-profile');
  // No opt-in, consent box or confirmation: the editor is the first thing, and a rule needs only its content.
  await ceo.getByText(/요청을 받을 선임 기기는 「자리·선임」에서 지정/).waitFor();
  await ceo.getByRole('button',{name:'기준 추가'}).click();
  assert.equal(await ceo.getByRole('checkbox').count(),0,'the CEO profile asks for no checkbox');
  assert.equal(await ceo.getByTestId('user-profile-preview').count(),0,'no preview panel stands in front of the rules');
  await ceo.getByRole('textbox',{name:'CEO 기준 내용'}).fill('결과에 검증한 빌드를 표시해 주세요.\n근거도 함께 적어 주세요.');
  await ceo.getByTestId('user-profile-save').click();
  await ceo.getByText('선임 프로필을 저장했습니다.').waitFor();
  assert.equal(ceoSnapshot.entries[0]?.title,'결과에 검증한 빌드를 표시해 주세요.','a blank title takes the first line');
  assert.ok(!ceoOps.some(op=>/enable|disable|status/.test(op)),'opening and saving never asks to switch sharing on');
  await page.goto(`${base}/?agentstoz-rooms=1&room=ceo`);
  await page.waitForFunction(()=>document.querySelector('[aria-label="CEO 기준 제목"]')?.value==='결과에 검증한 빌드를 표시해 주세요.');
  assert.match(await ceo.innerText(),/모든 OPS와 모든 프로젝트가 따르는 사장의 기준/);
  if(shots)await page.screenshot({path:join(shots,'07-ceo-profile.png')});
  pass('the CEO profile opens straight into its editor from the rooms and its direct route and saves a rule with nothing to set up');

  assert.deepEqual(errors,[],'no page errors');
  await verifyNeedsMe(browser);
  console.log(`\n${results.length} checks passed`);
}finally{
  await browser?.close();server.stop(true);rmSync(dataDir,{recursive:true,force:true});
}
