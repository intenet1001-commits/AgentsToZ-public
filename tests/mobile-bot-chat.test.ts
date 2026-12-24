import {afterEach,expect,test} from 'bun:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AgentsToZBotConversations,BOT_CONVERSATIONS_FILE} from '../src/agentstozBotConversations';
import type {AgentsToZBot} from '../src/agentstozBotContract';
import {AgentsToZBotMemory} from '../src/agentstozBotMemory';
import {createMobileBotChatHost} from '../src/mobileBotChatHost';
import {MOBILE_BOT_CHAT_ACTION,MOBILE_BOT_CHAT_TARGET,type MobileBotChatRequest} from '../src/mobileBotChatProtocol';
import {createMobileWorkspaceGateway} from '../src/mobileWorkspaceGateway';
import {normalizeMobileWorkspaceRequest,normalizeMobileWorkspaceResult,type MobileWorkspaceRequest,type MobileWorkspaceScope} from '../src/mobileWorkspaceProtocol';
import {readOnlyTerminalProbe} from '../src/remoteControlRelayController';
import {screenWorkroomReadOnlyRequest} from '../src/screenWorkroomListener';
import {WorkroomThreadStore} from '../src/workroomThreadStore';

const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{force:true,recursive:true});});
const requestId='msg_'+'1'.repeat(32);
const botId='bot_'+'3'.repeat(24);
const otherId='bot_'+'4'.repeat(24);
const timestamp='2026-12-15T00:00:00Z';
const conversationId=requestId;
const hostTarget='control_ops_fixture';
const ownBot:AgentsToZBot={
  botId,name:'운영 봇',scope:{kind:'general'},brain:{agent:'claude'},toolset:'general',instructions:'비공개 설정',
  approval:'auto',enabled:true,revision:1,createdAt:timestamp,updatedAt:timestamp,
};
const request=(botChat:MobileBotChatRequest,id=requestId):MobileWorkspaceRequest=>({
  operation:'workspace' as const,requestId:id,targetId:MOBILE_BOT_CHAT_TARGET,workspace:{action:MOBILE_BOT_CHAT_ACTION,botChat},
});

function setup(){
  const root=mkdtempSync(join(tmpdir(),'atz-mobile-bots-'));roots.push(root);
  const memory=new AgentsToZBotMemory(root);
  const lookup=[ownBot,{...ownBot,botId:otherId,name:'다른 프로젝트',scope:{kind:'project',projectId:'project_private'}} satisfies AgentsToZBot];
  const bot=(id:string)=>lookup.find(row=>row.botId===id)??null;
  let active=true,scopes:MobileWorkspaceScope[]=[MOBILE_BOT_CHAT_ACTION],targetIds=new Set(['project_ops']),connected=true;
  let launchGate:(()=>Promise<void>)|undefined;
  const launches:string[]=[];
  const writes:string[]=[];
  const session={id:'session_bot_1234',targetId:'project_ops',agent:'claude'};
  const conversations=new AgentsToZBotConversations({
    bot,store:new WorkroomThreadStore(root,{read:async()=>Buffer.alloc(32,2),create:async()=>Buffer.alloc(32,2)},{fileName:BOT_CONVERSATIONS_FILE}),
    live:()=>launches.length?session:null,
    inspect:()=>({inputRevision:writes.length,state:'running'}),
    rememberUserRequest:(id,text,allowed)=>memory.rememberUserRequest(id,text,allowed),
    open:async(_id,_revision,prompt,allowed)=>{
      await launchGate?.();
      if(allowed&&!allowed())throw Error('봇 대화 권한이 변경되었습니다.');
      launches.push(prompt);
      return {session,reused:false};
    },
    submit:async input=>{
      if(!input.active())throw Error('봇 대화 권한이 변경되었습니다.');
      input.writeEffectGate(()=>writes.push(input.text));
      return {written:true};
    },
  });
  const gateway=createMobileWorkspaceGateway({
    terminal:async()=>({}),active:()=>connected,
    resolve:async()=>[{controlId:hostTarget,runtimeTargetId:'project_ops'},{controlId:'control_private',runtimeTargetId:'project_private'}],
    consent:async()=>({targetIds,workspaceScopes:scopes,isActive:()=>active,requestOwner:'fixture'}),
    perform:async()=>{throw Error('generic handler must not see bot chat');},
    botChat:createMobileBotChatHost({bot,list:async()=>lookup,opsTarget:()=> 'project_ops',conversations}),
  });
  return {
    gateway,memory,conversations,launches,writes,
    scopes:(value:MobileWorkspaceScope[])=>{scopes=value;},
    projects:(value:string[])=>{targetIds=new Set(value);},
    holdLaunch:(fn:()=>Promise<void>)=>{launchGate=fn;},
    revoke:()=>{active=false;},
    connect:(value:boolean)=>{connected=value;},
    use:async(value:MobileBotChatRequest,id=requestId)=>{
      const result=await gateway(request(value,id),[],'fixture');
      if(!('botChat' in result))throw Error('missing mobile bot result');
      return result.botChat;
    },
  };
}

test('bot chat discovery exposes no bots and needs separate consent, a granted project and a direct connection',async()=>{
  const h=setup();
  h.scopes([]);
  expect(await h.use({kind:'availability'})).toEqual({kind:'availability'});
  await expect(h.use({kind:'list'})).rejects.toThrow('아젠투지봇 대화 권한');
  h.scopes([MOBILE_BOT_CHAT_ACTION]);h.projects([]);
  await expect(h.use({kind:'list'})).rejects.toThrow('아젠투지봇 대화 권한');
  h.projects(['project_ops']);
  const list=await h.use({kind:'list'});
  expect(list).toEqual({kind:'list',bots:[{id:botId,name:'운영 봇',agent:'claude',enabled:true,repliesInChat:true}],nextOffset:null});
  await expect(h.use({kind:'conversations',botId:otherId})).rejects.toThrow('아젠투지봇 대화 권한');
  await expect(h.gateway(request({kind:'list'}),[],'fixture',()=>true,'other-mac')).rejects.toThrow('직접 연결');
  h.connect(false);
  await expect(h.use({kind:'availability'})).rejects.toThrow('다시 연결');
});

test('mobile delivery, host memory, desktop history and retry all use the same journal',async()=>{
  const h=setup();
  const send={kind:'send',botId,text:'기억해: 릴리스 전 모바일을 확인한다.'} as const;
  await h.use(send);
  const receipt={kind:'receipt',botId,conversationId,requestId} as const;
  for(let i=0;i<40&&await h.conversations.delivery(conversationId,requestId)!=='written';i++)await Bun.sleep(10);
  expect(await h.use(receipt)).toEqual({kind:'receipt',delivery:'written'});
  expect(h.memory.read(botId).text).toBe('- 릴리스 전 모바일을 확인한다.');
  expect(h.launches).toEqual([send.text]);
  expect(await h.use(send)).toMatchObject({kind:'send',page:{conversation:{id:conversationId}}});
  expect(h.launches).toHaveLength(1);
  const desktop=await h.conversations.read(botId,conversationId);
  expect(desktop.messages.filter(row=>row.role==='user')).toHaveLength(1);
  expect(desktop.messages.some(row=>row.text==='이 봇의 기억에 저장했습니다.')).toBe(true);
  const mobile=await h.use({kind:'read',botId,conversationId});
  expect(mobile).toMatchObject({kind:'read',page:{terminal:{targetId:hostTarget,sessionId:'session_bot_1234'}}});
  expect(JSON.stringify(mobile)).not.toContain('project_ops');
  h.projects(['project_private']);
  expect(await h.use({...receipt,botId:otherId})).toEqual({kind:'receipt',delivery:'missing'});
  await expect(h.use({kind:'read',botId:otherId,conversationId})).rejects.toThrow('찾지 못했습니다');
});

test('quote-heavy messages mirrored from the terminal remain visible and do not break mobile history',async()=>{
  const h=setup();
  await h.use({kind:'send',botId,text:'일반 요청'});
  for(let i=0;i<40&&await h.conversations.delivery(conversationId,requestId)==='pending';i++)await Bun.sleep(10);
  expect(await h.conversations.delivery(conversationId,requestId)).toBe('written');
  for(const copies of [2200,2600]){
    const quoted='한글 입력 '+String.fromCharCode(34,92).repeat(copies);
    const committed=await h.conversations.prepareInput('session_bot_1234',quoted,copies);
    await committed?.();
    const desktop=await h.conversations.read(botId,conversationId);
    const desktopLatest=desktop.messages.at(-1);
    if(!desktopLatest)throw Error('missing desktop message');
    expect(desktopLatest.text).toBe(quoted);
    const current=await h.use({kind:'read',botId,conversationId});
    if(current?.kind!=='read')throw Error('missing chat page');
    const latest=current.page.messages.at(-1)!;
    expect(latest.seq).toBe(desktopLatest.seq);
    expect(latest.text.startsWith('한글 입력 ')).toBe(true);
    expect(latest.text.endsWith('[휴대폰에서 일부만 표시됩니다.]')).toBe(true);
    if(current.page.nextBefore!==null){
      const older=await h.use({kind:'read',botId,conversationId,beforeSeq:current.page.nextBefore});
      expect(older?.kind==='read'&&older.page.messages.some(row=>row.seq<latest.seq)).toBe(true);
    }
  }
});

test('revocation between admission and terminal launch leaves one recorded refusal without starting a bot',async()=>{
  const h=setup();
  let allowLaunch!:()=>void;
  const barrier=new Promise<void>(resolve=>{allowLaunch=resolve;});
  h.holdLaunch(()=>barrier);
  await h.use({kind:'send',botId,text:'전송할 요청'});
  h.revoke();
  allowLaunch();
  for(let i=0;i<40&&await h.conversations.delivery(conversationId,requestId)==='pending';i++)await Bun.sleep(10);
  expect(await h.conversations.delivery(conversationId,requestId)).toBe('recorded');
  expect(h.launches).toEqual([]);
  expect(h.writes).toEqual([]);
});

test('bot chat protocol rejects administrative fields and only marks validated reads safe during Screen hold',()=>{
  expect(screenWorkroomReadOnlyRequest(request({kind:'conversations',botId}))).toBe(true);
  expect(readOnlyTerminalProbe(request({kind:'availability'}))).toBe(true);
  expect(readOnlyTerminalProbe(request({kind:'send',botId,text:'작업 확인'}))).toBe(false);
  expect(screenWorkroomReadOnlyRequest(request({kind:'send',botId,text:'작업 확인'}))).toBe(false);
  const draft=request({kind:'send',botId,text:'작업 확인',conversationId});
  expect(()=>normalizeMobileWorkspaceRequest(draft)).toThrow();
  const incoming=request({kind:'send',botId,text:'작업 확인'});
  expect(()=>normalizeMobileWorkspaceRequest({...incoming,folderPath:'/tmp/private'})).toThrow();
  expect(()=>normalizeMobileWorkspaceRequest({...incoming,workspace:{...incoming.workspace,botChat:{...incoming.workspace.botChat,memory:'x'}}})).toThrow();
  expect(()=>normalizeMobileWorkspaceResult({kind:'workspace',action:MOBILE_BOT_CHAT_ACTION,botChat:{kind:'list',bots:[{...ownBot}],nextOffset:null}})).toThrow();
});
