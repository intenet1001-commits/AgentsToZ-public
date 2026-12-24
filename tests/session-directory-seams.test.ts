/** B0 (2026-12-06): the seams moved out of the 대화 세션 tab and the rail finder keep their old behaviour. */
import {afterEach,describe,expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {createSessionDirectoryLoader,createSessionDirectoryRequesters,localSessionDirectoryDevice,peerSessionDirectoryDevice,sessionDirectoryPeers} from '../src/sessionDirectoryLoader';
import {publishSessionDirectorySnapshots,readSessionDirectorySnapshots,resetSessionDirectorySnapshotsForTests,sessionDirectorySnapshotAge,subscribeSessionDirectorySnapshots} from '../src/sessionDirectorySnapshotCache';
import {matchWorkroomFinderLive,matchWorkroomFinderPast,orderWorkroomFinderItems,workroomFinderMatcher,workroomFinderPastCandidates,workroomFinderTokens} from '../src/workroomFinderMatch';
import {matchWorkroomFinderActions} from '../src/WorkroomSessionTabs';
import type {SessionDirectorySnapshot} from '../src/workroomSessionDirectoryModel';
import type {CommunityControlDevice} from '../src/agentDialogueControlClient';

const peer=(endpointId:string,deviceId:string,extra:Partial<CommunityControlDevice>={})=>({endpointId,deviceId,displayName:'아젠투지2호',kind:'ops',lastSeenAt:new Date().toISOString(),...extra}) as CommunityControlDevice;

describe('sessionDirectoryLoader',()=>{
  test('this Mac: one list plus discovery, the registry stays authoritative',async()=>{
    const asked:string[]=[];
    const load=createSessionDirectoryLoader({
      projects:()=>[{targetId:'registered-001',label:'등록 프로젝트'}],opsTargetId:()=>undefined,
      requester:key=>async request=>{asked.push(`${key}:${request.operation}`);return {sessions:[]} as any;},
      discoverTargets:async()=>({targets:[{targetId:'registered-001',label:'런타임 이름',branch:'main'},{targetId:'stray-001',label:'등록 안 된 것'}]}),
    });
    const result=await load(localSessionDirectoryDevice('아젠투지1호'));
    expect(asked).toEqual(['local:list']);
    expect(result.projects.map(project=>project.targetId)).toEqual(['registered-001']);
    expect(result.opsTargetId).toBeNull();
  });
  test('this Mac: a missing session list is an error, not an empty list',async()=>{
    const load=createSessionDirectoryLoader({projects:()=>[],opsTargetId:()=>null,requester:()=>async()=>({}) as any,discoverTargets:async()=>null});
    await expect(load(localSessionDirectoryDevice())).rejects.toThrow('이 기기의 작업 세션 목록을 확인하지 못했습니다.');
  });
  test('another Mac: its project list and one list; a Windows receiver is confirmed first',async()=>{
    const order:string[]=[];
    let release!:()=>void;const gate=new Promise<void>(done=>{release=done;});
    const load=createSessionDirectoryLoader({projects:()=>[],opsTargetId:()=>null,
      requester:key=>async()=>{order.push(`list:${key}`);return {sessions:[]} as any;},
      remoteProjects:async(endpointId,windowsDeviceId)=>{order.push(`projects:${endpointId}:${windowsDeviceId??''}`);if(windowsDeviceId)await gate;return {projects:[{targetId:'peer-001',label:'P'}],opsTargetId:'peer-001'};}});
    const pending=load({endpointId:'win-1',deviceId:'owner-w',label:'PC',local:false,windowsDeviceId:'receiver-1'});
    await Promise.resolve();await Promise.resolve();
    expect(order).toEqual(['projects:win-1:receiver-1']);
    release();
    const result=await pending;
    expect(order).toEqual(['projects:win-1:receiver-1','list:win-1']);
    expect(result.opsTargetId).toBe('peer-001');
  });
  test('owner checks refuse a replaced Mac and keep the draft wording',()=>{
    let roster=[peer('endpoint-1','owner-1')];
    const requesters=createSessionDirectoryRequesters(()=>roster);
    const device=peerSessionDirectoryDevice(roster[0]!);
    expect(device).toMatchObject({endpointId:'endpoint-1',deviceId:'owner-1',local:false});
    expect(()=>requesters.assertDeviceOwner(device)).not.toThrow();
    roster=[peer('endpoint-1','replacement')];
    expect(()=>requesters.assertDeviceOwner(device)).toThrow('대상 기기의 연결 소유자를 다시 확인하세요. 작성한 요청은 보존했습니다.');
    expect(()=>requesters.assertDeviceOwner(localSessionDirectoryDevice())).not.toThrow();
  });
  test('one requester per device key until its owner changes; unlisted keys are forgotten',()=>{
    let roster=[peer('endpoint-1','owner-1')];
    const requesters=createSessionDirectoryRequesters(()=>roster);
    const first=requesters.requester('endpoint-1');
    expect(requesters.requester('endpoint-1')).toBe(first);
    roster=[peer('endpoint-1','owner-2')];
    expect(requesters.requester('endpoint-1')).not.toBe(first);
    const local=requesters.requester('local','local');
    requesters.retain(new Set(['endpoint-1']));
    expect(requesters.requester('local','local')).not.toBe(local);
  });
  test('peers: Workroom-capable Macs only, at most 31 beside this one',()=>{
    const many=Array.from({length:40},(_,index)=>peer(`endpoint-${index}`,`owner-${index}`));
    const {peers,limited}=sessionDirectoryPeers(many);
    expect(peers.length).toBe(31);expect(limited).toBe(true);
    expect(sessionDirectoryPeers(many.slice(0,3)).limited).toBe(false);
  });
});

describe('sessionDirectorySnapshotCache',()=>{
  afterEach(resetSessionDirectorySnapshotsForTests);
  const snap=(key:string):SessionDirectorySnapshot=>({device:{endpointId:key,deviceId:key,label:key,local:false},projects:[],sessions:[],loading:false,error:'',observedAt:1});
  test('reads and subscribes; it never asks anything',()=>{
    expect(readSessionDirectorySnapshots().snapshots).toEqual([]);
    expect(sessionDirectorySnapshotAge(readSessionDirectorySnapshots(),5)).toBe(Infinity);
    let told=0;const stop=subscribeSessionDirectorySnapshots(()=>{told++;});
    const list=[snap('a')];
    publishSessionDirectorySnapshots(list,1000);publishSessionDirectorySnapshots(list,2000);
    expect(told).toBe(1);
    expect(readSessionDirectorySnapshots().snapshots.map(item=>item.device.endpointId)).toEqual(['a']);
    expect(sessionDirectorySnapshotAge(readSessionDirectorySnapshots(),16_000)).toBe(15_000);
    stop();publishSessionDirectorySnapshots([snap('b')],3000);expect(told).toBe(1);
  });
  test('the mirror is memory only (no storage, no request)',()=>{
    const source=readFileSync(new URL('../src/sessionDirectorySnapshotCache.ts',import.meta.url),'utf8');
    for(const word of ['localStorage','sessionStorage','fetch(','Request','indexedDB'])expect(source).not.toContain(word);
  });
});

describe('workroomFinderMatch',()=>{
  test('the rail re-exports the same action matcher',()=>{
    const actions=[{id:'a',label:'보기: 나란히',keywords:'브라우저',run:()=>{}},{id:'b',label:'보기: 브라우저',run:()=>{}}];
    expect(matchWorkroomFinderActions(actions,['브라우저']).map(action=>action.id)).toEqual(['b','a']);
  });
  test('keyboard matching finds initials and the other layout; exact needs the words',()=>{
    const keyboard=workroomFinderMatcher(workroomFinderTokens('ㅎㄱ'),'keyboard'),exact=workroomFinderMatcher(workroomFinderTokens('ㅎㄱ'),'exact');
    expect(keyboard('회계 대조')).toBe(true);expect(exact('회계 대조')).toBe(false);
    expect(workroomFinderMatcher([],'exact')('anything')).toBe(true);
    expect(workroomFinderMatcher(workroomFinderTokens('Codex  회계'),'exact')('회계 · codex')).toBe(true);
  });
  test('live rows match this Mac\'s request preview only when a preview reader is given',()=>{
    const sessions=[{id:'s1'},{id:'s2'}],matches=workroomFinderMatcher(['q4-17'],'keyboard');
    const preview=(id:string)=>id==='s1'?{first:'주간 회계',last:'누락 전표 Q4-17',at:1}:undefined;
    expect(matchWorkroomFinderLive(sessions,()=> 'codex',matches,preview)).toEqual([{kind:'live',session:{id:'s1'},requestPreview:'누락 전표 Q4-17'}]);
    expect(matchWorkroomFinderLive(sessions,()=> 'codex',matches)).toEqual([]);
  });
  test('past conversations: not running, not already listed, at most eight',()=>{
    const records=Array.from({length:12},(_,index)=>({id:`c${index}`,state:index===0?'running':'ended',sessionId:`s${index}`}));
    expect(workroomFinderPastCandidates(records,[{id:'s1'}]).map(record=>record.id)).not.toContain('c1');
    expect(matchWorkroomFinderPast(records,[{id:'s1'}],()=> '',()=>true).map(item=>item.record.id)).toEqual(['c2','c3','c4','c5','c6','c7','c8','c9']);
  });
  test('order: words → live, actions, past; none → live, past, actions',()=>{
    expect(orderWorkroomFinderItems(['x'],['L'],['A'],['P'])).toEqual(['L','A','P']);
    expect(orderWorkroomFinderItems([],['L'],['A'],['P'])).toEqual(['L','P','A']);
  });
});
