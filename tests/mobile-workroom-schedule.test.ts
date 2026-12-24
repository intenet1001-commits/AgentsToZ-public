import {expect,test} from 'bun:test';
import {MOBILE_WORKROOM_ARCHIVE_LIMIT,MOBILE_WORKROOM_SCHEDULE_ACTION,type MobileWorkroomScheduleResult} from '../src/mobileWorkroomSchedule';
import {normalizeMobileWorkspaceRequest,normalizeMobileWorkspaceResult,type MobileWorkspaceRequest,type MobileWorkspaceResult} from '../src/mobileWorkspaceProtocol';
import {createMobileWorkspaceGateway} from '../src/mobileWorkspaceGateway';
import {isBackgroundTerminalRequest} from '../src/remoteControlRelayController';
import {remoteScheduleMutationJournal} from '../src/RemoteWorkroomScheduleManager';

const sessionId='session_test_01';
const scheduleId='schedule_test_01';
const now=Date.parse('2026-12-02T12:00:00Z');
const request={operation:'workspace',targetId:'control_test_01',requestId:'request_test_01',
  workspace:{action:MOBILE_WORKROOM_SCHEDULE_ACTION,schedule:{operation:'create',sessionId,id:scheduleId,title:'예약',
    prompt:'시험 환경 상태를 요약해 주세요.',nextAt:now+600_000,expiresAt:now+86_400_000,intervalMs:0,maxRuns:1,consent:true}}} satisfies MobileWorkspaceRequest;

test('a re-opened schedule view shares the exact pending mutation only within the same connection and session',async()=>{
  const connection={},scope=JSON.stringify([request.targetId,sessionId]);
  const journal=remoteScheduleMutationJournal(connection),reopened=remoteScheduleMutationJournal(connection);
  const intent={operation:'remove',id:scheduleId,sessionId,expectedRevision:2,confirmed:true} as const;
  let release!:(reply:MobileWorkroomScheduleResult)=>void;
  let writes=0;
  const delayed=journal.write(scope,intent,()=>{writes++;return new Promise(resolve=>{release=resolve;});})
    .then(()=>'',(error:Error)=>error.message);
  expect(reopened.get(scope)).toEqual({intent,sending:true});
  expect(remoteScheduleMutationJournal({}).get(scope)).toBeNull();
  expect(reopened.get(JSON.stringify([request.targetId,'other_session']))).toBeNull();
  const send=async()=>{writes++;return {operation:'remove',id:scheduleId} as const;};
  await expect(reopened.write(scope,intent,send)).rejects.toThrow('결과부터 확인하세요');
  release({operation:'remove',id:'unrelated_schedule'});
  expect(await delayed).toContain('원래 요청과 다릅니다');
  expect(reopened.get(scope)).toEqual({intent,sending:false});
  await expect(reopened.write(scope,{...intent,id:'unrelated_schedule'},send)).rejects.toThrow('결과부터 확인하세요');
  expect(await reopened.write(scope,intent,send)).toEqual({operation:'remove',id:scheduleId});
  expect(journal.get(scope)).toBeNull();
  expect(writes).toBe(2);
});

test('the phone reuses the workroom schedule shape without accepting new conversations, grants, or a supplied target',()=>{
  expect(normalizeMobileWorkspaceRequest(structuredClone(request))).toEqual(request);
  for(const value of [{mode:'new-conversation'},{autoRestore:true},{remoteOrigin:{targetId:'other'}},{consent:false},{nextAt:Infinity}]){
    expect(()=>normalizeMobileWorkspaceRequest({...request,workspace:{...request.workspace,schedule:{...request.workspace.schedule,...value}}})).toThrow();
  }
  expect(isBackgroundTerminalRequest(request)).toBe(false);
  const list=normalizeMobileWorkspaceRequest({...request,workspace:{action:MOBILE_WORKROOM_SCHEDULE_ACTION,schedule:{operation:'list',sessionId}}});
  expect(isBackgroundTerminalRequest(list)).toBe(true);
});

test('mobile schedule replies reject a host session binding, account, or unrelated fields',()=>{
  const item={id:scheduleId,title:'예약',state:'active' as const,revision:1,nextAt:now+600_000,expiresAt:now+86_400_000,intervalMs:0,maxRuns:1,runCount:0};
  const reply={kind:'workspace',action:MOBILE_WORKROOM_SCHEDULE_ACTION,schedule:{operation:'create',item}} satisfies MobileWorkspaceResult;
  expect(normalizeMobileWorkspaceResult(reply)).toEqual(reply);
  for(const extra of [{binding:{targetId:'private'}},{accountId:'private'},{remoteOrigin:{bindingId:'private'}}]){
    expect(()=>normalizeMobileWorkspaceResult({...reply,schedule:{...reply.schedule,item:{...item,...extra}}})).toThrow();
  }
});

test('the mobile list can carry a bounded archive without exposing run ids or bindings',()=>{
  const run={state:'completed' as const,at:now,reason:'원래 응답을 확인했습니다.'};
  const reply={kind:'workspace',action:MOBILE_WORKROOM_SCHEDULE_ACTION,schedule:{operation:'list',eligible:false,items:[],nextOffset:null}} satisfies MobileWorkspaceResult;
  const archived={...reply,schedule:{...reply.schedule,archivedRuns:[run]}};
  expect(normalizeMobileWorkspaceResult(reply)).toEqual(reply);
  expect(normalizeMobileWorkspaceResult(archived)).toEqual(archived);
  for(const runs of [Array(MOBILE_WORKROOM_ARCHIVE_LIMIT+1).fill(run),[{...run,sessionId}], [{...run,runId:'private'}]]){
    expect(()=>normalizeMobileWorkspaceResult({...archived,schedule:{...archived.schedule,archivedRuns:runs}})).toThrow();
  }
});

test('the gateway checks the exact approved target and pairing before acting and after receiving the receipt',async()=>{
  let active=true,granted='runtime_test_01',permission=true,restore=false;
  const received:string[]=[];
  const gateway=createMobileWorkspaceGateway({
    terminal:async()=>({sessions:[]}),active:()=>active,
    resolve:async()=>[{controlId:request.targetId,runtimeTargetId:'runtime_test_01'}],
    consent:async()=>({targetIds:new Set(['runtime_test_01']),workspaceScopes:permission?['automation.manage']:[],
      automationGrant:{targetId:granted,bindingId:'original-pairing',grantRevision:2},requestOwner:'phone',isActive:()=>active}),
    perform:async()=>{throw Error('unrelated operation');},
    forward:async()=>{throw Error('must not forward');},
    manageAutomation:async(action,proof)=>{
      expect(action).toEqual(request.workspace.schedule);
      expect(proof.active()).toBe(true);
      received.push(proof.bindingId);
      if(restore)active=false;
      return {operation:'create',item:{id:scheduleId,title:'예약',state:'active',revision:1,nextAt:now+600_000,
        expiresAt:now+86_400_000,intervalMs:0,maxRuns:1,runCount:0}};
    },
  });
  permission=false;
  await expect(gateway(structuredClone(request),[],'owner')).rejects.toThrow('워크룸 예약 관리');
  permission=true;granted='other_target';
  await expect(gateway(structuredClone(request),[],'owner')).rejects.toThrow('워크룸 예약 관리');
  granted='runtime_test_01';
  await expect(gateway(structuredClone(request),[],'owner',()=>true,'device_ref_other')).rejects.toThrow('직접 연결한 Mac');
  expect(received).toEqual([]);
  const result=normalizeMobileWorkspaceResult(await gateway(structuredClone(request),[],'owner'));
  expect(result.schedule?.operation).toBe('create');
  restore=true;
  await expect(gateway(structuredClone(request),[],'owner')).rejects.toThrow('권한이 변경');
  expect(received).toEqual(['original-pairing','original-pairing']);
});
