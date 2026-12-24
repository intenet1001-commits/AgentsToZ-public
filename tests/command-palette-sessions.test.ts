/** 「찾기」's 세션 tab (desktop plan #3 integration, 2026-12-06): B0's snapshot mirror and this Mac's saved conversations as
 *  palette rows, opened only through the session directory. */
import {describe,expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {createPaletteSessionKeys,mergePaletteSnapshots,paletteNeedsLocalRead,paletteSessionNotes,paletteSessionView,PALETTE_LOCAL_FRESH_MS} from '../src/commandPaletteSessions';
import {decideWorkroomSessionOpen,requestWorkroomSessionOpen,workroomSessionOpenRequest} from '../src/workroomSessionOpenRequest';
import type {SessionDirectorySnapshot} from '../src/workroomSessionDirectoryModel';
import type {WorkroomConversation} from '../src/workroomConversationProtocol';

const read=(path:string)=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const now=new Date(2026,11,6,15,0).getTime();
const iso=(hour:number)=>new Date(2026,11,6,hour,0).toISOString();
const session=(id:string,targetId:string,hour:number,state:'running'|'exited'='running')=>({id,targetId,agent:'codex',state,createdAt:iso(hour),exitCode:state==='running'?null:0,cols:100,rows:28}) as any;
const local=(sessions:any[],extra:Partial<SessionDirectorySnapshot>={}):SessionDirectorySnapshot=>({
  device:{endpointId:'',deviceId:'local',label:'아젠투지1호',local:true},loading:false,error:'',observedAt:now,
  projects:[{targetId:'main-1',label:'회계',scope:'main',branch:'main'}],sessions,...extra});
const peer=(sessions:any[],extra:Partial<SessionDirectorySnapshot>={}):SessionDirectorySnapshot=>({
  device:{endpointId:'endpoint-2',deviceId:'owner-2',label:'아젠투지2호',local:false},loading:false,error:'',observedAt:now,
  projects:[{targetId:'peer-1',label:'블로그'}],sessions,...extra});
const record=(id:string,sessionId:string,hour:number,extra:Partial<WorkroomConversation>={}):WorkroomConversation=>({id,targetId:'main-1',agent:'codex',accountId:'a',accountLabel:'현재 CLI 계정',
  title:'',createdAt:iso(hour),updatedAt:iso(hour),revision:1,archived:false,state:'ended',sessionId,binding:'verified',...extra});

describe('rows',()=>{
  test('each item carries exactly the palette\'s display keys and an opaque key — no session, device or conversation ID',()=>{
    const view=paletteSessionView({snapshots:[local([session('sess-local-1','main-1',9)]),peer([session('sess-peer-1','peer-1',10)])],
      records:[record('conv-1','sess-gone',8,{title:'지난 회의'})],localLabel:'이 Mac',now},createPaletteSessionKeys());
    expect(view.items.length).toBe(3);
    for(const item of view.items){
      expect(Object.keys(item).sort()).toEqual(['at','device','key','kind','project','status','title']);
      expect(item.key).toMatch(/^s\d+$/);
      expect(JSON.stringify(item)).not.toMatch(/sess-|conv-1|endpoint-2|owner-2/);
    }
  });
  test('this Mac, another Mac and a saved conversation: kind, device word, status and what the directory is asked to open',()=>{
    const view=paletteSessionView({snapshots:[local([session('sess-local-1','main-1',9)]),peer([session('sess-peer-1','peer-1',10)])],
      records:[record('conv-1','sess-gone',8,{title:'지난 회의'})],localLabel:'이 Mac',now},createPaletteSessionKeys());
    const byTitle=(project:string)=>view.items.find(item=>item.project===project)!;
    const mine=byTitle('회계'),theirs=byTitle('블로그');
    expect(mine).toMatchObject({kind:'live',device:'이 Mac',status:'실행 중'});
    expect(view.targets.get(mine.key)).toEqual({deviceKey:'local',deviceId:'local',sessionId:'sess-local-1'});
    expect(theirs).toMatchObject({kind:'live',device:'아젠투지2호',status:'실행 중'});
    expect(view.targets.get(theirs.key)).toEqual({deviceKey:'endpoint-2',deviceId:'owner-2',sessionId:'sess-peer-1'});
    const saved=view.items.find(item=>item.title==='지난 회의')!;
    expect(saved).toMatchObject({kind:'past',device:'이 Mac',status:'저장된 대화'});
    expect(view.targets.get(saved.key)).toEqual({conversationId:'conv-1'});
    // Newest first, as 「시간순」 orders them.
    expect(view.items.map(item=>item.project)).toEqual(['블로그','회계','회계']);
  });
  test('an ended session is a 지난 대화 row, still opened as that session through the directory',()=>{
    const view=paletteSessionView({snapshots:[local([session('sess-done','main-1',9,'exited')])],records:null,localLabel:'이 Mac',now},createPaletteSessionKeys());
    expect(view.items[0]).toMatchObject({kind:'past',status:'종료'});
    expect(view.targets.get(view.items[0]!.key)).toEqual({deviceKey:'local',deviceId:'local',sessionId:'sess-done'});
  });
  test('a target the directory would refuse to parse is not offered (the click would vanish)',()=>{
    const view=paletteSessionView({snapshots:[local([session('bad id/with space','main-1',9),session('ok-1','main-1',10)])],records:null,localLabel:'이 Mac',now},createPaletteSessionKeys());
    expect(view.items.length).toBe(1);
    expect(view.targets.get(view.items[0]!.key)).toEqual({deviceKey:'local',deviceId:'local',sessionId:'ok-1'});
  });
  test('the same row keeps its key while the list streams in, so a pinned highlight never lands on another session',()=>{
    const keyOf=createPaletteSessionKeys();
    const first=paletteSessionView({snapshots:[local([session('a-1','main-1',9)])],records:null,localLabel:'이 Mac',now},keyOf);
    const second=paletteSessionView({snapshots:[local([session('a-1','main-1',9),session('b-1','main-1',11)])],records:null,localLabel:'이 Mac',now},keyOf);
    const keyFor=(view:typeof first,sessionId:string)=>[...view.targets].find(([,target])=>'sessionId' in target&&target.sessionId===sessionId)![0];
    expect(keyFor(second,'a-1')).toBe(keyFor(first,'a-1'));
    expect(keyFor(second,'b-1')).not.toBe(keyFor(first,'a-1'));
  });
  test('Enter asks the directory, which opens exactly that session once that device is listed (and refuses a changed owner)',()=>{
    const snapshots=[local([]),peer([session('sess-peer-1','peer-1',10)])];
    const view=paletteSessionView({snapshots,records:null,localLabel:'이 Mac',now},createPaletteSessionKeys());
    const target=view.targets.get(view.items[0]!.key)!;
    const request=workroomSessionOpenRequest(requestWorkroomSessionOpen(target,now),now);
    expect(request&&'sessionId' in request?request.sessionId:null).toBe('sess-peer-1');
    const decision=decideWorkroomSessionOpen(request as any,snapshots,now);
    expect(decision.kind).toBe('open');
    const replaced=[local([]),peer([],{device:{endpointId:'endpoint-2',deviceId:'someone-else',label:'아젠투지2호',local:false}})];
    expect(decideWorkroomSessionOpen(request as any,replaced,now).kind).toBe('refuse');
  });
});

describe('which list of this Mac',()=>{
  const mirrored=local([session('m-1','main-1',9)],{observedAt:now-20_000});
  test('the palette reads this Mac itself only when the mirror has no list of it or it is older than 15 s',()=>{
    expect(PALETTE_LOCAL_FRESH_MS).toBe(15_000);
    expect(paletteNeedsLocalRead([],now)).toBe(true);
    expect(paletteNeedsLocalRead([mirrored],now)).toBe(true);
    expect(paletteNeedsLocalRead([local([],{observedAt:now-5_000})],now)).toBe(false);
    expect(paletteNeedsLocalRead([peer([])],now)).toBe(true);
  });
  test('its own newer read replaces the mirror\'s list of this Mac; another Mac comes only from the mirror',()=>{
    const own=local([session('o-1','main-1',10)],{observedAt:now});
    const merged=mergePaletteSnapshots([mirrored,peer([])],own);
    expect(merged[0]).toBe(own);expect(merged[1]!.device.endpointId).toBe('endpoint-2');
  });
  test('a failed own read keeps the mirror\'s last list; with no mirror the failure itself is listed',()=>{
    const failed=local([],{observedAt:null,error:'이 기기의 작업 세션 목록을 확인하지 못했습니다.'});
    expect(mergePaletteSnapshots([mirrored],failed)[0]).toBe(mirrored);
    expect(mergePaletteSnapshots([],failed)[0]).toBe(failed);
    expect(mergePaletteSnapshots([mirrored],null)[0]).toBe(mirrored);
  });
});

describe('notes',()=>{
  test('loading, unread devices, a stale list and a failed saved-conversation read are said, never shown as 「없음」',()=>{
    expect(paletteSessionNotes({snapshots:[local([])],refreshing:true,localStale:false,mirrorAge:1_000,history:'idle'})).toEqual(['세션을 새로 읽는 중…']);
    expect(paletteSessionNotes({snapshots:[local([]),peer([],{error:'x'})],refreshing:false,localStale:false,mirrorAge:1_000,history:'loaded'}))
      .toEqual(['기기 1대를 읽지 못했습니다 — 그 기기의 세션은 빠져 있습니다']);
    expect(paletteSessionNotes({snapshots:[local([])],refreshing:false,localStale:false,mirrorAge:Infinity,history:'idle',peerCount:1}))
      .toEqual(['다른 기기의 세션은 「대화 세션」 탭을 한 번 연 뒤부터 보입니다']);
    expect(paletteSessionNotes({snapshots:[local([]),peer([])],refreshing:false,localStale:true,mirrorAge:180_000,history:'failed'})).toEqual([
      '이 기기의 세션을 새로 읽지 못해 마지막 목록을 보여 줍니다','다른 기기 목록은 3분 전 것입니다',
      '저장된 대화를 불러오지 못했습니다 — 「대화 세션」 탭의 「시간순」에서 다시 확인하세요',
    ]);
    expect(paletteSessionNotes({snapshots:[local([])],refreshing:false,localStale:false,mirrorAge:180_000,history:'loaded'})).toEqual([]);
  });
  test('a device whose refresh failed but whose last list is still shown is not called missing (integration review F4)',()=>{
    // SessionDirectoryInventory keeps the prior sessions on a failed refresh, and the palette still lists them.
    const kept=peer([session('sess-peer-1','peer-1',10)],{error:'timeout',observedAt:now-60_000});
    expect(paletteSessionView({snapshots:[local([]),kept],records:null,localLabel:'이 Mac',now},createPaletteSessionKeys()).items.length).toBe(1);
    expect(paletteSessionNotes({snapshots:[local([]),kept],refreshing:false,localStale:false,mirrorAge:1_000,history:'loaded'}))
      .toEqual(['기기 1대를 새로 읽지 못했습니다 — 그 기기는 마지막으로 읽은 목록입니다']);
    const never=peer([],{error:'timeout',observedAt:null,device:{endpointId:'endpoint-3',deviceId:'owner-3',label:'아젠투지3호',local:false}});
    expect(paletteSessionNotes({snapshots:[local([]),kept,never],refreshing:false,localStale:false,mirrorAge:1_000,history:'loaded'})).toEqual([
      '기기 1대를 읽지 못했습니다 — 그 기기의 세션은 빠져 있습니다','기기 1대를 새로 읽지 못했습니다 — 그 기기는 마지막으로 읽은 목록입니다']);
  });
  test('with no other community device, nothing suggests other devices\' sessions (integration review F5)',()=>{
    for(const peerCount of [undefined,0])
      expect(paletteSessionNotes({snapshots:[local([])],refreshing:false,localStale:false,mirrorAge:Infinity,history:'idle',peerCount})).toEqual([]);
    expect(paletteSessionNotes({snapshots:[local([])],refreshing:false,localStale:false,mirrorAge:Infinity,history:'idle',peerCount:2}))
      .toEqual(['다른 기기의 세션은 「대화 세션」 탭을 한 번 연 뒤부터 보입니다']);
    expect(read('src/App.tsx')).toContain('peerCount: communityDockDevices.length,');
  });
});

describe('wiring',()=>{
  const valueImports=(text:string)=>text.split('\n').filter(line=>/^import\s+(?!type\b)/.test(line)).join('\n');
  test('the source reads the mirror and this Mac only; heavy readers are loaded on demand; it never reaches another device',()=>{
    const hook=read('src/useCommandPaletteSessions.ts'),adapter=read('src/commandPaletteSessions.ts');
    for(const text of [hook,adapter]){
      expect(text).not.toContain('communityTerminalTransport');
      expect(text).not.toContain('loadCommunityRemoteProjects');
      expect(text).not.toContain('listCommunityControlDevices');
      expect(text).not.toMatch(/\bfetch\(/);
    }
    expect(valueImports(hook)).not.toMatch(/sessionDirectoryLoader|WorkroomConversationPanel|workroomConversationClient/);
    expect(hook).toContain("await import('./sessionDirectoryLoader')");
    expect(hook).toContain('createSessionDirectoryRequesters(()=>[])');
    expect(hook).toContain('cachedWorkroomConversationFirstPage()');
    expect(hook).toContain('requestWorkroomSessionOpen(target);');
    expect(adapter).not.toContain('publishSessionDirectorySnapshots');
    expect(hook).not.toContain('publishSessionDirectorySnapshots');
  });
  test('App passes the sessions and workspace actions; 「기록」 asks for the 시간순 view; the directory leaves the hub for a request',()=>{
    const app=read('src/App.tsx');
    expect(app).not.toContain('COMMAND_PALETTE_EXTENSIONS');
    expect(app).toContain('extensions={paletteExtensions}');
    expect(app).toContain('sessions: paletteSessions,');
    expect(app).toContain("history: { disabledReason: localOnly, run: () => { requestWorkroomDirectoryView('timeline'); setActiveTab('terminal'); } },");
    expect(app).toContain('automations: { disabledReason: localOnly, run: () => setShowAutomations(true) },');
    expect(app).toContain("...(isDeployedWeb() ? {} : { 'agentstoz-rooms': { run: openRoomsWindow } }),");
    expect(app).toContain('run: () => setWorktreeCleanupProjects(worktreeCleanupCandidates),');
    expect(app).toContain("onOpened: () => setActiveTab('terminal'),");
    const deviceSwitch=read('src/WorkroomDeviceSwitch.tsx');
    expect(deviceSwitch).toContain('window.addEventListener(WORKROOM_SESSION_OPEN_EVENT,show);window.addEventListener(WORKROOM_DIRECTORY_VIEW_EVENT,show);');
  });
  test('a requested view or saved conversation is what goes on screen: a session view left open is closed, its draft kept (F7)',()=>{
    const directory=read('src/WorkroomSessionDirectory.tsx');
    expect(directory).toContain('takePendingWorkroomDirectoryView();setDirectoryView(request.view);closeView();};');
    expect(directory).toContain("setDirectoryView('timeline');setFilter(previous=>previous==='all'||previous==='local'?previous:'all');setQuery('');closeView();");
    // closeView only hides the view: the panel stays mounted with its draft, and 「워크룸 다시 보기」 brings it back.
    expect(directory).toContain("const closeView=useCallback(()=>{actionGeneration.current++;setOpening('');setViewOpen(false);},[]);");
    expect(directory).toContain('data-testid="session-directory-resume-view" onClick={()=>setViewOpen(true)}');
    // Declared before the effects that use it (a later const would be read before it exists).
    expect(directory.indexOf('const closeView=useCallback(')).toBeLessThan(directory.indexOf('const onViewRequest='));
  });
  test('while the palette is closed the hook neither listens to the mirror nor builds rows (F8)',()=>{
    const hook=read('src/useCommandPaletteSessions.ts');
    expect(hook).toContain('const active=open&&enabled;');
    expect(hook).toContain('useSyncExternalStore(active?subscribeSessionDirectorySnapshots:NO_SUBSCRIPTION,');
    expect(hook).toContain('const activity=active?options.activity:undefined;');
    expect(hook).toContain('useMemo(()=>active?paletteSessionView(');
    expect(hook).toContain(':CLOSED_VIEW,');
    expect(hook).toContain(':CLOSED_NOTES,');
  });
});
