import {describe,expect,spyOn,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {parseRoomKey} from '../src/agentstozRooms';
import {agentstozRoomsActionTarget,agentstozRoomsQuery,parseAgentstozRoomsAction,parseAgentstozRoomsWindow,readAgentstozThreadWorkroom,type AgentstozThreadWorkroomAction} from '../src/agentstozRoomsWindow';
import {parseVoicePopout} from '../src/voicePopout';
import {parseWorkroomPopout} from '../src/workroomPopout';
import type {AiTerminalSummary} from '../src/aiTerminalProtocol';
import type {WorkroomThreadSummary} from '../src/workroomThreadProtocol';

const root=join(import.meta.dir,'..');
const golden=JSON.parse(readFileSync(join(root,'tests/fixtures/agentstoz-rooms-window-golden.json'),'utf8')) as {rooms:{room:string;valid:boolean}[]};

describe('「아젠투지 대화」 window route',()=>{
  test('the room grammar is the one Rust checks (shared golden table)',()=>{
    for(const {room,valid} of golden.rooms)expect([room,parseRoomKey(room)===room]).toEqual([room,valid]);
  });
  test('only ?agentstoz-rooms=1 with an optional room opens it; a bad room opens 전체방',()=>{
    expect(parseAgentstozRoomsWindow('?agentstoz-rooms=1')).toEqual({room:'all'});
    expect(parseAgentstozRoomsWindow('?agentstoz-rooms=1&room=device:dev3')).toEqual({room:'device:dev3'});
    expect(parseAgentstozRoomsWindow('?agentstoz-rooms=1&room=device%3Adev3')).toEqual({room:'device:dev3'});
    expect(parseAgentstozRoomsWindow('?agentstoz-rooms=1&room=self')).toEqual({room:'self'});
    expect(parseAgentstozRoomsWindow('?agentstoz-rooms=1&room=device:a/b')).toEqual({room:'all'});
    for(const search of ['','?agentstoz-rooms=0','?agentstoz-rooms=1&room=all&x=1','?agentstoz-rooms=1&room=all&room=self','?room=all&agentstoz-rooms=1','?voice-popout=1'])
      expect(parseAgentstozRoomsWindow(search)).toBeNull();
    // The other windows' routes do not claim this one, and this one does not claim theirs.
    expect([parseVoicePopout('?agentstoz-rooms=1'),parseWorkroomPopout('?agentstoz-rooms=1')]).toEqual([null,null]);
    for(const {room,valid} of golden.rooms)if(valid)expect(parseAgentstozRoomsWindow(agentstozRoomsQuery(room))).toEqual({room});
  });
  test('main.tsx routes the window to its own lazy app, never the whole App',()=>{
    const main=readFileSync(join(root,'src/main.tsx'),'utf8');
    expect(main).toContain("parseAgentstozRoomsWindow(window.location.search)");
    expect(main).toMatch(/React\.lazy\(\(\)=>import\('\.\/AgentsToZRoomsApp'\)/);
  });
});

describe('hand-offs from the rooms window to the main window',()=>{
  const devices=[{key:'30000000-0000-4000-8000-000000000001'}];
  const handoff:AgentstozThreadWorkroomAction={kind:'thread-workroom',key:devices[0]!.key,targetId:'anchor_project',threadId:'thread_pending',sessionId:'session_pending'};
  test('only Workroom navigation shapes are accepted',()=>{
    expect(parseAgentstozRoomsAction({kind:'device-workroom',key:devices[0]!.key})).toEqual({kind:'device-workroom',key:devices[0]!.key});
    expect(parseAgentstozRoomsAction({kind:'ops-workroom',key:null})).toEqual({kind:'ops-workroom'});
    expect(parseAgentstozRoomsAction(handoff)).toEqual(handoff);
    const group={...handoff,participantTargetId:'project_two'};
    expect(parseAgentstozRoomsAction(group)).toEqual(group);
    for(const bad of [null,'x',{kind:'device-workroom'},{kind:'device-workroom',key:'../x'},{kind:'ops-workroom',key:'x'},{kind:'ask-all'},{kind:'submit',key:'x'},
      {...handoff,threadId:'../x'},{...handoff,sessionId:undefined},{...handoff,targetId:'path/not-target'},{...handoff,participantTargetId:'x'},
      {...handoff,prompt:'start something'}])
      expect(parseAgentstozRoomsAction(bad)).toBeNull();
  });
  test('the main window acts only on a device it lists now, and opens OPS only where it exists',()=>{
    expect(agentstozRoomsActionTarget({kind:'device-workroom',key:devices[0]!.key},devices,false)).not.toBeNull();
    expect(agentstozRoomsActionTarget({kind:'device-workroom',key:'30000000-0000-4000-8000-000000000009'},devices,true)).toBeNull();
    expect(agentstozRoomsActionTarget({kind:'ops-workroom'},devices,false)).toBeNull();
    expect(agentstozRoomsActionTarget({kind:'ops-workroom'},[],true)).toEqual({kind:'ops-workroom'});
    expect(agentstozRoomsActionTarget(handoff,devices,false)).toEqual(handoff);
    expect(agentstozRoomsActionTarget(handoff,[],true)).toBeNull();
  });
  test('Rust registers both commands and keeps the window’s capability to events only',()=>{
    const lib=readFileSync(join(root,'src-tauri/src/lib.rs'),'utf8');
    expect(lib).toContain('rooms_window::open_agentstoz_rooms_window,');
    expect(lib).toContain('rooms_window::agentstoz_rooms_action,');
    const cap=JSON.parse(readFileSync(join(root,'src-tauri/capabilities/agentstoz-rooms.json'),'utf8'));
    expect([cap.windows,cap.permissions]).toEqual([['agentstoz-rooms'],['core:event:allow-listen','core:event:allow-unlisten']]);
  });
  const time='2026-11-15T01:00:00.000Z';
  const pending={id:handoff.threadId,title:'질문 있는 업무',agent:'codex',sessionId:handoff.sessionId,state:'needs-answer',revision:4,createdAt:time,updatedAt:time} satisfies WorkroomThreadSummary;
  const running:AiTerminalSummary={id:handoff.sessionId,targetId:handoff.targetId,agent:'codex',state:'running',createdAt:time,exitCode:null,cols:80,rows:24};
  function mockCommunity(thread:WorkroomThreadSummary,sessions:AiTerminalSummary[]){
    const calls:{operation:string;targetEndpointId:string;request:{kind:string;body:{operation:string;requestId:string;targetId?:string;workspace?:unknown}}}[]=[];
    const run=async (_url:Parameters<typeof fetch>[0],init?:RequestInit)=>{
      const envelope=JSON.parse(String(init?.body)) as (typeof calls)[number];
      calls.push(envelope);
      const read=envelope.request.body.operation==='workspace';
      const result=read?{kind:'workspace',action:'workroom.threads.read',threads:{thread,messages:[]}}:{sessions};
      return Response.json({success:true,response:{ok:true,body:{result}}});
    };
    const spy=spyOn(globalThis,'fetch').mockImplementation(Object.assign(run,{preconnect:fetch.preconnect}));
    return {calls,restore:()=>spy.mockRestore()};
  }
  test('the exact pending Workroom is reopened with authenticated reads only',async()=>{
    const host=mockCommunity(pending,[running]);
    try{
      expect(await readAgentstozThreadWorkroom(handoff)).toEqual({targetId:handoff.targetId,thread:pending});
      expect(host.calls).toEqual([
        {operation:'call',targetEndpointId:handoff.key,request:{kind:'terminal',body:{operation:'workspace',requestId:expect.any(String),targetId:handoff.targetId,workspace:{action:'workroom.threads.read',thread:{threadId:handoff.threadId}}}}},
        {operation:'call',targetEndpointId:handoff.key,request:{kind:'terminal',body:{operation:'list',requestId:expect.any(String)}}},
      ]);
    }finally{host.restore();}
  });
  test('a group question opens the selected participant session instead of the anchor',async()=>{
    const participant={targetId:'second_project',label:'프로젝트 2',threadId:'second_thread',sessionId:'second_session',agent:'claude' as const,state:'needs-answer' as const,revision:7};
    const parent={...pending,participants:[{targetId:handoff.targetId,label:'프로젝트 1',threadId:'first_thread',sessionId:pending.sessionId,agent:pending.agent,state:pending.state,revision:pending.revision},participant]};
    const sessions=[running,{...running,id:participant.sessionId,targetId:participant.targetId,agent:participant.agent}];
    const host=mockCommunity(parent,sessions);
    try{
      await expect(readAgentstozThreadWorkroom(handoff)).rejects.toThrow('답변할 프로젝트');
      const opened=await readAgentstozThreadWorkroom({...handoff,sessionId:participant.sessionId,participantTargetId:participant.targetId});
      expect(opened.targetId).toBe(participant.targetId);
      expect(opened.thread).toMatchObject({id:participant.threadId,sessionId:participant.sessionId,agent:participant.agent});
    }finally{host.restore();}
  });
  test('answered, replaced, mismatched and inaccessible sessions do not open a substitute',async()=>{
    for(const [thread,sessions,readCount] of [
      [{...pending,state:'running'},[running],1],
      [{...pending,sessionId:'new_session'},[running],1],
      [{...pending,id:'other_thread'},[running],1],
      [pending,[{...running,targetId:'other_target'}],2],
      [pending,[{...running,state:'exited',exitCode:0}],2],
    ] as const){
      const host=mockCommunity(thread,[...sessions]);
      try{await expect(readAgentstozThreadWorkroom(handoff)).rejects.toThrow();expect(host.calls).toHaveLength(readCount);}
      finally{host.restore();}
    }
  });
});

describe('ways into the window',()=>{
  const read=(path:string)=>readFileSync(join(root,path),'utf8');
  test('the dock offers 「아젠투지 대화」 in place of the per-device and 「모든 OPS에 묻기」 entries it holds',()=>{
    const dock=read('src/components/AgentsToZVoiceDock.tsx');
    expect(dock).toContain('data-testid="voice-dock-open-rooms"');
    expect(dock).toMatch(/\{!onOpenRooms&&onAskAllOps&&/);
    expect(dock).toMatch(/\{!onOpenRooms&&onOpenDeviceWorkroom&&/);
    // 「<이 기기> 워크룸 열기」 stays: the window's 「이 기기」 room hands back to it.
    expect(dock).toContain('data-testid="voice-dock-open-ops-workroom"');
  });
  test('the dock also opens 「아젠투지봇 대화」 on this Mac, not on the phone\'s remote dock',()=>{
    const dock=read('src/components/AgentsToZVoiceDock.tsx');
    expect(dock).toMatch(/\{!remote&&<button type="button" data-testid="voice-dock-open-bots"[^>]*\n?[^>]*onClick=\{\(\)=>\{setMenu\(false\);void openAgentstozBotsWindow\(\)/);
    const i18n=read('src/i18n.ts');
    expect(i18n.match(/"botsMenu":/g)?.length).toBe(i18n.match(/"leadProfile":/g)?.length);
  });
  // 2026-11-08, iPhone 17 Pro: the phone's dock still listed 「OPS 열고 작업 맡기기 · <기기>」 per device after the Mac's moved to
  // one entry. Phone audit the same day: the entry opened 「커뮤니티」 while the rooms were a second pane, 「아젠투지 단톡방」.
  // Now it opens the phone's one 「아젠투지 대화」 pane at its rooms, as the Mac's opens its window.
  test('the phone dock has the same single entry, opening 원격 작업 › 아젠투지 대화 at its rooms, and no per-device list',()=>{
    const portal=read('src/remote-control-portal-main.tsx');
    const mount=portal.slice(portal.indexOf('<AgentsToZVoiceDock remote'),portal.indexOf('/>',portal.indexOf('<AgentsToZVoiceDock remote')));
    expect(mount).toContain("onOpenRooms={opsControlId?()=>{openRooms();navigateWorkspace('workroom');}:undefined}");
    expect(portal).toContain("const openRooms=useCallback(()=>{setRoomsTask(null);setRemotePane('community');},[]);");
    expect(mount).not.toContain('onOpenDeviceWorkroom');
    expect(mount).not.toContain('onAskAllOps');
    expect(read('src/components/AgentsToZVoiceDock.tsx')).toContain("title={remote?'전체방과 기기별 방을 봅니다.");
  });
  test('the voice window opens it directly (its label may call the command); the main window from its dock and tools',()=>{
    expect(read('src/VoicePopoutApp.tsx')).toMatch(/onOpenRooms=\{\(\)=>void openAgentstozRoomsWindow\('all'\)/);
    const rust=read('src-tauri/src/rooms_window.rs');
    expect(rust).toMatch(/label=="main"\|\|label==crate::voice_popout::LABEL/);
    const app=read('src/App.tsx');
    expect(app).toContain('onOpenRooms={isDeployedWeb()?undefined:openRoomsWindow}');
    expect(app).toContain('data-testid="agentstoz-rooms-open"');
    expect(read('src/CommunityChatPanel.tsx')).toContain('data-testid="workroom-community-rooms"');
  });
  test('the main window takes hand-offs only through the target check, once more against a fresh list for a device',()=>{
    const app=read('src/App.tsx');
    expect(app).toMatch(/listenAgentstozRoomsActions\(action=>\{void roomsActionRef\.current\(action\);\}\)/);
    const handler=app.slice(app.indexOf('roomsActionRef.current=async'),app.indexOf('listenAgentstozRoomsActions(action'));
    expect(handler.match(/agentstozRoomsActionTarget\(/g)?.length).toBe(2);
    expect(handler).toContain('listCommunityControlDevices()');
    expect(handler).toContain("requestWorkroomDevice(target.key,{ops:true})");
    expect(handler).toContain('await readAgentstozThreadWorkroom(target)');
    expect(handler).toContain('await openOpsWorkroom()');
  });
});
