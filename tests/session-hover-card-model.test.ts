/** #8 session hover card (2026-12-06): what the card says, from what the screen already holds. */
import {describe,expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {sessionHoverCard,sessionHoverTime,sessionHoverTurnLine,thisDeviceWord,type SessionHoverCardInput} from '../src/sessionHoverCardModel';
import {sessionHoverCardPosition} from '../src/SessionHoverCard';
import {sessionDirectoryProjectOf,sessionDirectoryRowCard,sessionDirectoryLiveGroups,type SessionDirectorySnapshot} from '../src/workroomSessionDirectoryModel';
import type {WorkroomActivityView} from '../src/workroomActivityProtocol';

const now=new Date(2026,11,6,15,0).getTime();
const base:SessionHoverCardInput={title:'주간 회계 대조',project:'회계',device:{local:true},kind:'live',stateLabel:'실행 중',at:new Date(2026,11,6,9,54).toISOString()};
const card=(input:Partial<SessionHoverCardInput>)=>sessionHoverCard({...base,...input},{thisDevice:'이 Mac',now});
const lines=(input:Partial<SessionHoverCardInput>)=>Object.fromEntries(card(input).lines.map(line=>[line.key,line.text]));
const activity=(state:WorkroomActivityView['state']):WorkroomActivityView=>({sessionId:'s',targetId:'t',agent:'codex',state,since:now,turn:1,source:'transcript',exact:true,lastOutputAt:now});

describe('this Mac',()=>{
  test('a counted turn: files and lines',()=>{
    expect(lines({turnChanges:[{startedAt:1,at:2,files:3,added:12,deleted:4,exactLines:true,committed:false}]}).turn).toBe('이번 턴: 파일 3개 · +12 −4');
  });
  test('a turn with a file of unknown lines says 이상 (carried files)',()=>{
    expect(lines({turnChanges:[{startedAt:1,at:2,files:2,added:5,deleted:0,exactLines:false,committed:false}]}).turn).toBe('이번 턴: 파일 2개 · +5 −0 이상');
  });
  test('the latest turn is the one shown',()=>{
    expect(lines({turnChanges:[{startedAt:9,at:10,files:1,added:1,deleted:0,exactLines:true,committed:false},{startedAt:1,at:2,files:7,added:1,deleted:1,exactLines:true,committed:false}]}).turn).toBe('이번 턴: 파일 1개 · +1 −0');
  });
  test('not asked yet / nothing recorded / not counted are told apart',()=>{
    expect(lines({turnChanges:null}).turn).toBe('이번 턴 변경 확인 전');
    expect(lines({}).turn).toBe('이번 턴 변경 확인 전');
    expect(lines({turnChanges:[]}).turn).toBe('이번 턴 변경 기록 없음');
    const skipped=card({turnChanges:[{startedAt:1,at:2,skipped:'not-git'}]}).lines.find(line=>line.key==='turn')!;
    expect(skipped.text).toBe('이번 턴: 변경 파일을 세지 않음');expect(skipped.tip).toContain('git 저장소가 아닌');
  });
  test('a turn in progress says so instead of the last count',()=>{
    expect(lines({activity:activity('working'),turnChanges:[{startedAt:1,at:2,files:3,added:1,deleted:1,exactLines:true,committed:false}]}).turn).toBe('진행 중인 턴');
  });
  test('device, state and start',()=>{
    const shown=lines({stateLabel:'응답 필요'});
    expect(shown.device).toBe('기기: 이 Mac');
    expect(shown.state).toBe('응답 필요 · 09:54 시작');
    expect(card({}).title).toBe('주간 회계 대조');
  });
});

describe('another Mac',()=>{
  test('the turn line is a placeholder; its own turn log is never read here',()=>{
    const shown=lines({device:{local:false,label:'아젠투지2호'},turnChanges:[{startedAt:1,at:2,files:9,added:9,deleted:9,exactLines:true,committed:false}]});
    expect(shown.turn).toBe('이번 턴 변경은 그 기기에서만 집계합니다');
    expect(shown.device).toBe('기기: 아젠투지2호');
  });
});

describe('branch and project',()=>{
  test('an unknown branch drops its line; a known one is the current branch',()=>{
    expect(lines({}).branch).toBeUndefined();
    expect(lines({branch:'  '}).branch).toBeUndefined();
    const branch=card({branch:'feature/q4'}).lines.find(line=>line.key==='branch')!;
    expect(branch.text).toBe('브랜치: feature/q4');expect(branch.tip).toBe('지금 브랜치');
  });
  test('a worktree is named under its project',()=>{
    expect(lines({worktree:{name:'회계-wt'}}).project).toBe('회계 · 워크트리 회계-wt');
    expect(lines({worktree:{}}).project).toBe('회계 · 워크트리');
  });
  test('line order: project, device, branch, turn, state',()=>{
    expect(card({branch:'main',account:'현재 CLI 계정',hint:'⌥ 클릭: 새 창으로'}).lines.map(line=>line.key)).toEqual(['project','device','branch','turn','state','account','hint']);
  });
  test('a saved conversation has no turn line and says when it last changed',()=>{
    const shown=lines({kind:'saved',stateLabel:'저장된 대화',at:new Date(2026,11,4,8,5).toISOString()});
    expect(shown.turn).toBeUndefined();expect(shown.state).toBe('저장된 대화 · 마지막 12월 4일 08:05');
  });
});

test('helpers: device word, time, position',()=>{
  expect(thisDeviceWord('MacIntel')).toBe('이 Mac');expect(thisDeviceWord('Win32')).toBe('이 기기');
  expect(sessionHoverTime('nope',now)).toBe('');
  expect(sessionHoverTurnLine({device:{local:true},kind:'saved'})).toBeNull();
  // Beside a rail row; flips left at the right edge; below a list row, flips above at the bottom; never off screen.
  expect(sessionHoverCardPosition({top:100,bottom:130,left:0,right:240},{width:300,height:120},{width:1280,height:800},'beside')).toEqual({left:248,top:100});
  expect(sessionHoverCardPosition({top:100,bottom:130,left:1000,right:1270},{width:300,height:120},{width:1280,height:800},'beside')).toEqual({left:692,top:100});
  expect(sessionHoverCardPosition({top:700,bottom:740,left:20,right:600},{width:300,height:120},{width:1280,height:800},'below')).toEqual({left:20,top:572});
  expect(sessionHoverCardPosition({top:10,bottom:40,left:1200,right:1270},{width:300,height:120},{width:1280,height:800},'below')).toEqual({left:972,top:48});
});

describe('directory rows (sessionDirectoryRowCard)',()=>{
  const snapshot=(local:boolean):SessionDirectorySnapshot=>({device:{endpointId:local?'':'endpoint-1',deviceId:local?'local':'owner-1',label:local?'아젠투지1호':'아젠투지2호',local},loading:false,error:'',observedAt:1,
    projects:[{targetId:'main-1',label:'회계',scope:'main',branch:'main'},{targetId:'wt-1',projectTargetId:'main-1',label:'회계-wt',scope:'worktree',branch:'feature/q4'}],
    sessions:[{id:'s-1',targetId:'wt-1',agent:'codex',state:'running',createdAt:new Date(now).toISOString(),exitCode:null,cols:100,rows:28,accountLabel:'현재 CLI 계정'} as any]});
  test('this Mac: the worktree under its project, its branch, the ⌥ hint',()=>{
    const local=snapshot(true),row=sessionDirectoryLiveGroups(local)[0]!.rows[0]!;
    const input=sessionDirectoryRowCard(local,row,[{startedAt:1,at:2,files:1,added:2,deleted:3,exactLines:true,committed:false}]);
    expect(input).toMatchObject({project:'회계',worktree:{name:'회계-wt'},branch:'feature/q4',device:{local:true},hint:'⌥ 클릭: 새 창으로'});
    expect(sessionHoverCard(input,{thisDevice:'이 Mac',now}).lines.find(line=>line.key==='turn')!.text).toBe('이번 턴: 파일 1개 · +2 −3');
  });
  test('another Mac: never this window\'s turn answer, no ⌥ hint',()=>{
    const peer=snapshot(false),row=sessionDirectoryLiveGroups(peer)[0]!.rows[0]!;
    const input=sessionDirectoryRowCard(peer,row,[{startedAt:1,at:2,files:1,added:2,deleted:3,exactLines:true,committed:false}]);
    expect(input.turnChanges).toBeNull();expect(input.hint).toBeUndefined();expect(input.device).toEqual({local:false,label:'아젠투지2호'});
  });
  test('a project the list does not know: no branch',()=>{
    expect(sessionDirectoryProjectOf([],'gone')).toEqual({worktree:null,branch:null});
  });
});

describe('sources',()=>{
  const read=(path:string)=>readFileSync(new URL(`../src/${path}`,import.meta.url),'utf8');
  test('a hover never asks a host: the card only reads the last answer',()=>{
    for(const file of ['SessionHoverCard.tsx','sessionHoverCardModel.ts']){
      const source=read(file);
      for(const word of ['loadWorkroomTurnChanges','askWorkroomTurnChanges','requestWorkroomHistory','fetch(','terminalLocalRequest'])expect(source).not.toContain(word);
    }
    expect(read('WorkroomSessionDirectory.tsx')).toContain('lastWorkroomTurnChanges(row.session.id)');
    expect(read('WorkroomSessionTabs.tsx')).toContain('lastWorkroomTurnChanges(s.id)');
  });
  test('carded rows drop their title tip (no double tooltip)',()=>{
    const directory=read('WorkroomSessionDirectory.tsx');
    const button=directory.slice(directory.indexOf('function SessionDirectoryRowButton'),directory.indexOf('function SessionDirectoryLiveList'));
    expect(button).not.toContain('title=');
    expect(read('WorkroomSessionTabs.tsx')).toContain('title={card ? undefined :');
  });
  test('the card CSS is token-only and hidden on a phone',()=>{
    const css=read('SessionHoverCard.css');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(\s*\d/);
    expect(css).toContain('@media (max-width:640px), (pointer:coarse)');
  });
});
