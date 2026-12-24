/** #4 「시간순」 (2026-12-06): one list of every session by time, from what the 대화 세션 tab already holds. */
import {afterEach,describe,expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {sessionHistoryBucket,sessionHistoryEmpty,sessionHistoryGroups,sessionHistoryLoading,sessionHistoryProblems,sessionHistoryRelative,sessionHistoryRows,sessionHistoryScopeNote,type SessionHistoryRow} from '../src/sessionHistoryModel';
import type {SessionDirectorySnapshot} from '../src/workroomSessionDirectoryModel';
import type {WorkroomConversation} from '../src/workroomConversationProtocol';
import type {WorkroomActivityView} from '../src/workroomActivityProtocol';
import {cachedWorkroomConversationFirstPage,publishWorkroomConversationFirstPage,resetWorkroomConversationPagesForTests,WORKROOM_CONVERSATION_PAGE_CACHE_MS} from '../src/WorkroomConversationPanel';

// Saturday 2026-12-05 15:00 local; the week began Monday 2026-11-30.
const now=new Date(2026,11,5,15,0).getTime();
const at=(day:number,hour=10,minute=0)=>new Date(2026,11,day,hour,minute).toISOString();
const session=(id:string,targetId:string,createdAt:string,state:'running'|'exited'='running')=>({id,targetId,agent:'codex',state,createdAt,exitCode:state==='running'?null:0,cols:100,rows:28}) as any;
const snapshot=(local:boolean,sessions:any[],extra:Partial<SessionDirectorySnapshot>={}):SessionDirectorySnapshot=>({
  device:{endpointId:local?'':'endpoint-2',deviceId:local?'local':'owner-2',label:local?'아젠투지1호':'아젠투지2호',local},loading:false,error:'',observedAt:now,
  projects:local?[{targetId:'main-1',label:'회계',scope:'main',branch:'main'},{targetId:'wt-1',projectTargetId:'main-1',label:'회계-wt',scope:'worktree',branch:'feature/q4'}]:[{targetId:'peer-1',label:'블로그'}],
  sessions,...extra});
const record=(id:string,sessionId:string,updatedAt:string,extra:Partial<WorkroomConversation>={}):WorkroomConversation=>({id,targetId:'main-1',agent:'codex',accountId:'a',accountLabel:'현재 CLI 계정',title:'',createdAt:updatedAt,updatedAt,revision:1,archived:false,state:'ended',sessionId,binding:'verified',...extra});
const keys=(rows:readonly SessionHistoryRow[])=>rows.map(row=>row.key);

describe('merging',()=>{
  test('a saved conversation of a live session on this Mac is that one row, opening the live session',()=>{
    const rows=sessionHistoryRows({snapshots:[snapshot(true,[session('s-1','main-1',at(5,9))])],records:[record('c-1','s-1',at(5,9),{title:'저장한 제목',state:'running'})]});
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatchObject({kind:'live',title:'저장한 제목',status:'running'});
    expect(rows[0]!.kind==='live'&&rows[0]!.record?.id).toBe('c-1');
  });
  test('a saved conversation needs the same project and agent to merge',()=>{
    const rows=sessionHistoryRows({snapshots:[snapshot(true,[session('s-1','main-1',at(5,9))])],records:[record('c-1','s-1',at(5,9),{targetId:'wt-1'})]});
    expect(rows.map(row=>row.kind).sort()).toEqual(['live','saved']);
  });
  test('another Mac never gets a saved conversation, even with the same session id',()=>{
    const rows=sessionHistoryRows({snapshots:[snapshot(true,[]),snapshot(false,[session('s-1','peer-1',at(5,8))])],records:[record('c-1','s-1',at(5,7))]});
    const peer=rows.find(row=>row.deviceKey==='endpoint-2')!;
    expect(peer.kind).toBe('live');expect(peer.kind==='live'&&peer.record).toBeUndefined();
    const saved=rows.find(row=>row.kind==='saved')!;
    expect(saved.deviceKey).toBe('local');
  });
  test('without this Mac in the list (a filter on another Mac) no saved row appears',()=>{
    const rows=sessionHistoryRows({snapshots:[snapshot(true,[]),snapshot(false,[])],records:[record('c-1','s-9',at(5,7))],filter:'endpoint-2'});
    expect(rows).toEqual([]);
  });
});

describe('order and status',()=>{
  const activity=(id:string,state:WorkroomActivityView['state'],since:number):[string,WorkroomActivityView]=>[id,{sessionId:id,targetId:'main-1',agent:'codex',state,since,turn:1,source:'transcript',exact:true,lastOutputAt:since}];
  test('this Mac by its last change, another Mac by start, saved by update — newest first',()=>{
    const rows=sessionHistoryRows({
      snapshots:[snapshot(true,[session('old-start','main-1',at(1)),session('plain','main-1',at(5,11))]),snapshot(false,[session('peer','peer-1',at(5,12))])],
      records:[record('c-saved','gone',at(5,13))],
      activity:new Map([activity('old-start','needs-answer',new Date(2026,11,5,14).getTime())]),
    });
    expect(keys(rows)).toEqual(['local:old-start','saved:c-saved','endpoint-2:peer','local:plain']);
    expect(rows.map(row=>row.status)).toEqual(['attention','saved','running','running']);
  });
  test('ended sessions say 종료; another Mac\'s running rows stay 실행 중',()=>{
    const rows=sessionHistoryRows({snapshots:[snapshot(true,[session('done','main-1',at(5,9),'exited')]),snapshot(false,[session('p','peer-1',at(5,9))])],records:[]});
    expect(Object.fromEntries(rows.map(row=>[row.key,row.status]))).toEqual({'local:done':'ended','endpoint-2:p':'running'});
  });
});

describe('day groups',()=>{
  test('midnight and the Monday week start are the boundaries',()=>{
    expect(sessionHistoryBucket(new Date(2026,11,5,0,0).getTime(),now)).toBe('today');
    expect(sessionHistoryBucket(new Date(2026,11,4,23,59).getTime(),now)).toBe('yesterday');
    expect(sessionHistoryBucket(new Date(2026,11,4,0,0).getTime(),now)).toBe('yesterday');
    expect(sessionHistoryBucket(new Date(2026,11,3,23,59).getTime(),now)).toBe('week');
    expect(sessionHistoryBucket(new Date(2026,10,30,0,0).getTime(),now)).toBe('week');
    expect(sessionHistoryBucket(new Date(2026,10,29,23,59).getTime(),now)).toBe('earlier');
    expect(sessionHistoryBucket(now+60_000,now)).toBe('today');
    expect(sessionHistoryBucket(0,now)).toBe('earlier');
  });
  test('on a Monday, yesterday (Sunday) is 어제 and 이번 주 is empty',()=>{
    const monday=new Date(2026,11,7,9).getTime();
    expect(sessionHistoryBucket(new Date(2026,11,6,12).getTime(),monday)).toBe('yesterday');
    expect(sessionHistoryBucket(new Date(2026,11,5,12).getTime(),monday)).toBe('earlier');
  });
  test('groups keep the row order and drop empty ones',()=>{
    const rows=sessionHistoryRows({snapshots:[snapshot(true,[session('a','main-1',at(5,9)),session('b','main-1',at(2,9)),session('c','main-1',at(4,9))])],records:[]});
    expect(sessionHistoryGroups(rows,now).map(group=>[group.title,keys(group.rows)])).toEqual([['오늘',['local:a']],['어제',['local:c']],['이번 주',['local:b']]]);
  });
  test('relative time',()=>{
    expect(sessionHistoryRelative(now-20_000,now)).toBe('방금');
    expect(sessionHistoryRelative(now-5*60_000,now)).toBe('5분 전');
    expect(sessionHistoryRelative(now-3*3600_000,now)).toBe('3시간 전');
    expect(sessionHistoryRelative(now-2*86_400_000,now)).toBe('2일 전');
    expect(sessionHistoryRelative(new Date(2026,10,1,9).getTime(),now)).toBe('11월 1일');
  });
});

describe('project, branch, title, search',()=>{
  test('a worktree is named under its project with the project list\'s current branch',()=>{
    const [row]=sessionHistoryRows({snapshots:[snapshot(true,[session('w','wt-1',at(5,9))])],records:[]});
    expect(row).toMatchObject({project:'회계',worktree:{name:'회계-wt'},branch:'feature/q4'});
  });
  test('an unknown branch stays blank (another Mac does not send one)',()=>{
    const [row]=sessionHistoryRows({snapshots:[snapshot(false,[session('p','peer-1',at(5,9))])],records:[]});
    expect(row!.branch).toBeNull();
  });
  test('title: saved title, else this Mac\'s first request, else the session label',()=>{
    const previews=new Map([['s-2',{first:'주간 회계 대조',last:'누락 전표 Q4-17',at:now}]]);
    const rows=sessionHistoryRows({snapshots:[snapshot(true,[session('s-1','main-1',at(5,9)),session('s-2','main-1',at(5,8))])],records:[],titles:new Map([['s-1','제목 있음']]),previews});
    expect(rows.map(row=>row.title)).toEqual(['제목 있음','주간 회계 대조']);
  });
  test('search: title, project, device, branch; this Mac\'s request preview; every word',()=>{
    const previews=new Map([['s-1',{first:'주간 회계 대조',last:'누락 전표 Q4-17',at:now}]]);
    const input={snapshots:[snapshot(true,[session('s-1','main-1',at(5,9)),session('w','wt-1',at(5,8))]),snapshot(false,[session('s-1','peer-1',at(5,7))])],records:[] as WorkroomConversation[],previews};
    expect(keys(sessionHistoryRows({...input,query:'q4-17'}))).toEqual(['local:s-1']);
    expect(sessionHistoryRows({...input,query:'q4-17'})[0]!.requestPreview).toBe('누락 전표 Q4-17');
    expect(keys(sessionHistoryRows({...input,query:'feature/q4'}))).toEqual(['local:w']);
    expect(keys(sessionHistoryRows({...input,query:'아젠투지2호 블로그'}))).toEqual(['endpoint-2:s-1']);
    expect(keys(sessionHistoryRows({...input,query:'ㅂㄹㄱ'}))).toEqual(['endpoint-2:s-1']);
    expect(sessionHistoryRows({...input,query:'회계 없음단어'})).toEqual([]);
  });
});

describe('unknown is never 「없음」',()=>{
  test('saved conversations not read: no 「없음」 even when nothing else is listed',()=>{
    expect(sessionHistoryEmpty([],{observed:true,savedLoaded:false,query:''})).toBe('unknown');
    expect(sessionHistoryEmpty([],{observed:false,savedLoaded:true,query:''})).toBe('loading');
    expect(sessionHistoryEmpty([],{observed:true,savedLoaded:true,query:''})).toBe('none');
    expect(sessionHistoryEmpty([],{observed:true,savedLoaded:true,query:'x'})).toBe('no-match');
  });
  test('records=null keeps live rows and adds no saved rows',()=>{
    const rows=sessionHistoryRows({snapshots:[snapshot(true,[session('s-1','main-1',at(5,9))])],records:null});
    expect(keys(rows)).toEqual(['local:s-1']);
  });
});

describe('a failed device read is said, never 「불러오는 중」 (review B-3)',()=>{
  test("this Mac's failed list is a problem line like any other device's",()=>{
    const never=snapshot(true,[],{error:'이 기기의 작업 세션 목록을 확인하지 못했습니다.',observedAt:null});
    const stale=snapshot(true,[session('s-1','main-1',at(5,9))],{error:'이 기기의 작업 세션 목록을 확인하지 못했습니다.'});
    expect(sessionHistoryProblems([never],{})).toEqual([never]);
    expect(sessionHistoryProblems([stale],{})).toEqual([stale]);
    expect(sessionHistoryProblems([snapshot(true,[])],{})).toEqual([]);
    const peer=snapshot(false,[]);
    expect(sessionHistoryProblems([peer],{'endpoint-2':'5분 전'})).toEqual([peer]);
    expect(sessionHistoryProblems([snapshot(true,[])],{'':'5분 전'})).toEqual([]);
  });
  test('a list that failed before its first answer is not loading',()=>{
    expect(sessionHistoryEmpty([],{observed:false,failed:true,savedLoaded:true,query:''})).toBe('failed');
    expect(sessionHistoryEmpty([],{observed:false,failed:false,savedLoaded:true,query:''})).toBe('loading');
    expect(sessionHistoryLoading([snapshot(true,[],{error:'x',observedAt:null})])).toBe(false);
    expect(sessionHistoryLoading([snapshot(true,[],{observedAt:null})])).toBe(true);
    expect(sessionHistoryLoading([snapshot(true,[],{loading:true})])).toBe(true);
    expect(sessionHistoryLoading([snapshot(true,[])])).toBe(false);
  });
});

describe('the scope note (review B-6)',()=>{
  test('the join hint only when this Mac is known to be outside the community',()=>{
    expect(sessionHistoryScopeNote({remote:true,inside:false})).toBe('remote');
    expect(sessionHistoryScopeNote({remote:false,inside:false})).toBe('join');
    expect(sessionHistoryScopeNote({remote:false,inside:true})).toBe('remote');
    expect(sessionHistoryScopeNote({remote:false,inside:null})).toBe('remote');
  });
});

describe('the shared first page (memory, 15 s)',()=>{
  afterEach(resetWorkroomConversationPagesForTests);
  test('fresh within 15 s, then read again',()=>{
    const result={protocolVersion:'workroom-history-v1',storeInstanceId:'store',records:[]} as any;
    expect(cachedWorkroomConversationFirstPage(1000)).toBeNull();
    publishWorkroomConversationFirstPage(result,1000);
    expect(cachedWorkroomConversationFirstPage(1000+WORKROOM_CONVERSATION_PAGE_CACHE_MS)).toBe(result);
    expect(cachedWorkroomConversationFirstPage(1001+WORKROOM_CONVERSATION_PAGE_CACHE_MS)).toBeNull();
  });
  test('a failed read (no records) is never cached as an empty page',()=>{
    publishWorkroomConversationFirstPage({protocolVersion:'workroom-history-v1',storeInstanceId:'store'} as any,1000);
    expect(cachedWorkroomConversationFirstPage(1000)).toBeNull();
  });
});

describe('sources',()=>{
  const read=(path:string)=>readFileSync(new URL(`../src/${path}`,import.meta.url),'utf8');
  test('a saved row\'s press reviews only; the execute is the review\'s own button',()=>{
    const list=read('SessionHistoryList.tsx');
    expect(list).toContain('onClick={()=>openReview(row.record)}');
    expect(list.split('executeWorkroomConversationResume(').length-1).toBe(1);
    expect(list).toContain('data-testid="session-history-resume" disabled={working} onClick={()=>void execute(record,review.review)}');
    expect(list).toContain('settleHeldWorkroomResume(workroomResumeStorage(),receipt)');
  });
  test('the old resume path is the same review + execute',()=>{
    const panel=read('WorkroomConversationPanel.tsx');
    expect(panel).toContain('const checked=await reviewWorkroomConversation(store,record);');
    expect(panel).toContain('return executeWorkroomConversationResume(store,record,checked,storage,replaces);');
    expect(panel).toContain('savePendingWorkroomResume(storage,receipt,replaces);\n  let value:WorkroomHistoryResult;');
  });
  test('the remote scope is said, and history CSS uses tokens only',()=>{
    expect(read('SessionHistoryList.tsx')).toContain("'다른 기기의 저장된 대화는 그 기기에서만 볼 수 있습니다'");
    expect(read('SessionHistoryList.css')).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(\s*\d/);
  });
  test('the view choice is a guarded viewer convenience',()=>{
    const directory=read('WorkroomSessionDirectory.tsx');
    expect(directory).toContain("try{const value=localStorage.getItem(SESSION_DIRECTORY_VIEW_KEY);");
    expect(directory).toContain("catch{return 'devices';}");
  });
});
