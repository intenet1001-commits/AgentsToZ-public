import {describe,expect,test} from 'bun:test';
import {normalizeMobileWorkspaceRequest,normalizeMobileWorkspaceResult,type MobileWorkspaceRequest,type MobileWorkspaceResult} from '../src/mobileWorkspaceProtocol';
import {createMobileWorkspaceGateway} from '../src/mobileWorkspaceGateway';
import {isBackgroundTerminalRequest} from '../src/remoteControlRelayController';
import {REMOTE_COMMUNITY_ASK_ACTION,REMOTE_COMMUNITY_ASK_COMMUNITY_REFUSAL,REMOTE_COMMUNITY_ASK_MAX_BYTES,REMOTE_COMMUNITY_ASK_RATE_LIMITED,
  REMOTE_COMMUNITY_ASK_RATE_PER_MINUTE} from '../src/remoteCommunityAsks';
import {REMOTE_ROOM_POST_ACTION,REMOTE_ROOM_TASKS_ACTION,remoteRoomPostTaskLine} from '../src/remoteRoomPost';
import {communityDeviceRef,phoneRoomTaskTarget} from '../src/communityDeviceRef';
import type {RouterDevice} from '../src/agentstozRoomRouter';

const id=(n:number)=>`60000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const post=(workspace:Record<string,unknown>)=>({operation:'workspace',requestId:'request_post_0001',targetId:'control_ops_1',
  workspace:{action:REMOTE_ROOM_POST_ACTION,...workspace}});

describe('room.post on the wire (PLAN P3)',()=>{
  test('work results are a bounded read of exact original IDs and never include routing details',()=>{
    const request:MobileWorkspaceRequest={operation:'workspace',requestId:'request_post_0001',targetId:'control_ops_1',
      workspace:{action:REMOTE_ROOM_TASKS_ACTION,taskIds:[id(1),id(2)]}};
    expect(normalizeMobileWorkspaceRequest(request)).toEqual(request);
    expect(isBackgroundTerminalRequest(normalizeMobileWorkspaceRequest(request))).toBe(true);
    for(const taskIds of [[],[id(1),id(1)],[id(1),id(2),id(3),id(4)],['endpoint']])
      expect(()=>normalizeMobileWorkspaceRequest(post({action:REMOTE_ROOM_TASKS_ACTION,taskIds}))).toThrow();
    const tasks=[{
      requestId:id(2),device:'3호-회사',at:123,label:'완료',settled:true,result:'완료한 작업입니다.',
    }];
    const reply:MobileWorkspaceResult={kind:'workspace',action:REMOTE_ROOM_TASKS_ACTION,roomTasks:tasks};
    expect(normalizeMobileWorkspaceResult(reply)).toEqual(reply);
    expect(()=>normalizeMobileWorkspaceResult({...reply,roomTasks:[{...tasks[0],endpointId:'internal'}]})).toThrow();
  });
  test('the Mac takes the post as typed — @mentions included — with its ID and 질문/작업, and nothing else',()=>{
    const ok=normalizeMobileWorkspaceRequest(post({postId:id(1),text:'@3호 빌드 번호 알려줘',postMode:'ask'}));
    expect(ok.workspace).toMatchObject({action:'room.post',postId:id(1),text:'@3호 빌드 번호 알려줘',postMode:'ask'});
    for(const bad of [{postId:'x',text:'q',postMode:'ask'},{postId:id(1),text:'q',postMode:'chat'},{postId:id(1),text:'',postMode:'ask'},
      {postId:id(1),text:'q',postMode:'ask',endpointIds:[id(2)]},{postId:id(1),text:'가'.repeat(REMOTE_COMMUNITY_ASK_MAX_BYTES),postMode:'task'}])
      expect(()=>normalizeMobileWorkspaceRequest(post(bad))).toThrow();
    // 'mode' stays the Workroom effort field: a post never borrows it.
    expect(()=>normalizeMobileWorkspaceRequest(post({postId:id(1),text:'q',mode:'ask'}))).toThrow();
  });
  test('the phone reads a question as the ask cards and a task as one receipt — never both, never extra keys',()=>{
    const task=normalizeMobileWorkspaceResult({kind:'workspace',action:'room.post',roomPost:{mode:'task',device:'3호-회사',requestId:id(2)}});
    expect(task.roomPost).toEqual({mode:'task',device:'3호-회사',requestId:id(2)});
    expect(remoteRoomPostTaskLine(task.roomPost!)).toBe('3호-회사 작업 기록을 받았습니다.');
    expect(normalizeMobileWorkspaceResult({kind:'workspace',action:'room.post',communityAsks:{asks:[]}}).communityAsks).toEqual({asks:[]});
    for(const bad of [{roomPost:{mode:'task',device:'3호',requestId:id(2)},communityAsks:{asks:[]}},{},{roomPost:{mode:'task',device:'3호',requestId:id(2),text:'x'}},
      {roomPost:{mode:'ask',device:'3호',requestId:id(2)}},{communityAsks:{asks:[]},extra:1}])
      expect(()=>normalizeMobileWorkspaceResult({kind:'workspace',action:'room.post',...bad})).toThrow();
  });
  test('a device room carries one opaque target and only the task operation',()=>{
    const workspace={postId:id(1),text:'@모두처럼 적힌 문자열도 요청 본문',postMode:'task',deviceRef:'a'.repeat(16)};
    expect(normalizeMobileWorkspaceRequest(post(workspace)).workspace).toMatchObject(workspace);
    expect(()=>normalizeMobileWorkspaceRequest(post({...workspace,postMode:'ask'}))).toThrow();
    expect(()=>normalizeMobileWorkspaceRequest(post({...workspace,deviceRef:'endpoint-opaque-uuid'}))).toThrow();
  });
  test('a device room never resolves by display name or moves to a replacement endpoint',()=>{
    const first:RouterDevice={key:'device:first',name:'아젠투지 2호',short:'2호',endpointId:id(3),canAsk:true,canFanout:true,badge:null};
    const replacement={...first,key:'device:replacement',endpointId:id(4)};
    const ref=communityDeviceRef(first.endpointId!);
    expect(phoneRoomTaskTarget(ref,[replacement,first])).toEqual(first);
    expect(phoneRoomTaskTarget(ref,[replacement])).toBeNull();
    expect(phoneRoomTaskTarget(ref,[{...first,canAsk:false}])).toBeNull();
    expect(phoneRoomTaskTarget(ref,[first,{...first,key:'device:conflict'}])).toBeNull();
  });
  test('a post is a send, not a read: it is never retried in the background',()=>{
    expect(isBackgroundTerminalRequest(post({postId:id(1),text:'q',postMode:'ask'}) as never)).toBe(false);
  });
});

describe('the gateway',()=>{
  function fixture(){
    const calls={perform:0,forward:0};
    const gateway=createMobileWorkspaceGateway({
      terminal:async()=>({sessions:[]}),active:()=>true,
      resolve:async()=>[{controlId:'control_ops_1',runtimeTargetId:'runtime_ops_1'}],
      consent:async()=>({targetIds:new Set(['runtime_ops_1']),workspaceScopes:[],isActive:()=>true,requestOwner:'device_1234'}),
      perform:async(request:{workspace:{action:string}})=>{calls.perform++;return {kind:'workspace',action:request.workspace.action,communityAsks:{asks:[]}};},
      opsRuntimeTargetId:()=>'runtime_ops_1',
      forward:async()=>{calls.forward++;throw new Error('forward must not run');},
    } as never);
    return {gateway,calls};
  }
  test('posts share the asks budget: a phone cannot start more OPS tasks a minute by mixing the two',async()=>{
    const {gateway,calls}=fixture();
    const send=(n:number,action:string)=>gateway({operation:'workspace',requestId:`request_post_${1000+n}`,targetId:'control_ops_1',
      workspace:action===REMOTE_ROOM_POST_ACTION?{action,postId:id(n),text:'@3호 q',postMode:'ask'}:{action,fanoutId:id(n),question:'q'}} as never,[],'owner');
    for(let n=0;n<REMOTE_COMMUNITY_ASK_RATE_PER_MINUTE;n++)await send(n,n%2?REMOTE_ROOM_POST_ACTION:REMOTE_COMMUNITY_ASK_ACTION);
    await expect(send(99,REMOTE_ROOM_POST_ACTION)).rejects.toThrow(REMOTE_COMMUNITY_ASK_RATE_LIMITED);
    expect(calls.perform).toBe(REMOTE_COMMUNITY_ASK_RATE_PER_MINUTE);
  });
  test('another community Mac never routes a post for this phone',async()=>{
    const {gateway,calls}=fixture();
    await expect(gateway(post({postId:id(1),text:'q',postMode:'ask'}) as never,[],'owner',()=>true,'device_ref_1ho')).rejects.toThrow(REMOTE_COMMUNITY_ASK_COMMUNITY_REFUSAL);
    await expect(gateway(post({action:REMOTE_ROOM_TASKS_ACTION,taskIds:[id(1)]}) as never,[],'owner',()=>true,'device_ref_1ho')).rejects.toThrow(REMOTE_COMMUNITY_ASK_COMMUNITY_REFUSAL);
    expect(calls).toEqual({perform:0,forward:0});
  });
});
