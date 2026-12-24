import {describe,expect,test} from 'bun:test';
import {configuredHallReportSlot,createScheduledHallFollower,hallAutomationRun,hallReportDue,hallReportId,hallReportLast,hallReportPeriodEnd,hallReportProgress,hallReportQuestion,hallReportSlot,hallReportState} from '../src/hallReport';
import {buildAutomationList} from '../src/automationList';
import {buildDesktopAutomations} from '../src/desktopAutomations';
import {deriveFanoutRequestId,OPS_FANOUT_HEADER} from '../src/opsRequestFanout';
import {OPS_REQUEST_VERSION,opsRequestId,opsRequestText} from '../src/opsRequestProtocol';
import type {OpsSentFanout,OpsSentFanoutDevice} from '../src/opsSentLedgerModel';

describe('전체방 정기 업무보고',()=>{
  test('slots are 00·06·12·18 local, and each covers the six hours before it',()=>{
    expect(hallReportSlot(new Date(2026,10,29,5,59)).key).toBe('20261129-00');
    expect(hallReportSlot(new Date(2026,10,29,6,0)).key).toBe('20261129-06');
    const s=hallReportSlot(new Date(2026,10,29,13,10));
    expect(s.key).toBe('20261129-12');
    expect(s.at-s.from).toBe(6*3600_000);
  });
  test('due once per slot, and not after the grace',()=>{
    expect(hallReportDue(new Date(2026,10,29,6,5),null)?.key).toBe('20261129-06');
    expect(hallReportDue(new Date(2026,10,29,6,5),'20261129-06')).toBeNull();
    expect(hallReportDue(new Date(2026,10,29,8,0),null)).toBeNull();
  });
  test('IDs come from the slot alone and are valid request IDs',()=>{
    const a=hallReportId('20261129-06','fanout');
    expect(opsRequestId(a)).toBe(a);
    expect(hallReportId('20261129-06','fanout')).toBe(a);
    expect(hallReportId('20261129-06','self')).not.toBe(a);
    expect(hallReportId('20261129-12','fanout')).not.toBe(a);
  });
  test('the executive brief covers status, blockers, the next six hours, and the finish estimate',()=>{
    const q=hallReportQuestion(hallReportSlot(new Date(2026,10,29,0,10)));
    expect(q).toContain('정기 업무보고(24시)');
    for(const part of ['업무 상태','미완료·결정할 일','다음 6시간에 진행할 일','이후 계획·예상 종료','근거가 없으면 미확인 또는 미정'])expect(q).toContain(part);
    expect(opsRequestText(q)).toBe(q);
  });
  test('the configured report uses the same absolute instant and next time on each surface',()=>{
    const at=Date.parse('2026-12-11T21:27:00Z'),nextAt=Date.parse('2026-12-12T03:05:00Z');
    const schedule={revision:'test',timeZone:'Asia/Seoul',reportMinutes:[387,725],startsAt:at-1000,lastAt:at,nextAt};
    const slot=configuredHallReportSlot(schedule)!;
    expect(hallReportDue(new Date(at+60_000),null,slot)).toEqual(slot);
    expect(hallReportDue(new Date(at-1),null,slot)).toBeNull();
    expect(hallReportDue(new Date(at+91*60_000),null,slot)).toBeNull();
    expect(hallReportDue(new Date(at+10),slot.key,slot)).toBeNull();
    const question=hallReportQuestion(slot);
    const near=at+10;
    expect(hallReportPeriodEnd(OPS_FANOUT_HEADER+question,near)).toBe(at);
    expect(hallReportPeriodEnd(OPS_FANOUT_HEADER+question.replace('21:27:00','21:28:00'),near)).toBeNull();
    expect(hallReportLast(hallReportState(slot.key,true))).toBe(slot.key);
    const input={schedules:[],routines:[],now:near,hall:{enabled:true,lead:'self' as const,nextAt}};
    expect(buildAutomationList(input).rows[0]?.nextAt).toBe(nextAt);
    expect(buildDesktopAutomations({...input,runs:[],hostEnabled:true,sessionLive:()=>false,targetLabel:()=>null,botLabel:()=>null})
      .automations[0]?.nextAt).toBe(nextAt);
  });
  test('state file round-trips; damage reads as none',()=>{
    const last='20261129-06';
    expect(hallReportLast(hallReportState(last))).toBe(last);
    expect(hallReportProgress(hallReportState(last))).toEqual({last,selfPending:false});
    expect(hallReportProgress(hallReportState(last,true))).toEqual({last,selfPending:true});
    expect(hallReportProgress('{"version":1,"last":"20261129-06"}')).toEqual({last,selfPending:false});
    expect(hallReportLast('{')).toBeNull();
    expect(hallReportLast(null)).toBeNull();
  });
});

const slot=hallReportSlot(new Date(2026,11,5,12));
const fanoutId=hallReportId(slot.key,'fanout');
const question=hallReportQuestion(slot);
function device(n:number):OpsSentFanoutDevice{
  const endpointId=`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
  return {endpointId,deviceId:`device-${n}`,displayName:`Mac ${n}`,requestId:deriveFanoutRequestId(fanoutId,endpointId)};
}
function report():OpsSentFanout{
  const accepted=device(1),unreached=device(2),unknown=device(3),denied=device(4);
  return {kind:'fanout',fanoutId,question,createdAt:slot.at,updatedAt:slot.at,asked:true,
    devices:[
      {...accepted,receipt:{version:OPS_REQUEST_VERSION,requestId:accepted.requestId,state:'running',createdAt:slot.at,updatedAt:slot.at,windowOpened:true}},
      {...unreached,error:{code:'AGENT_DIALOGUE_CONTROL_UNREACHED',outcome:'not-sent',error:'offline'}},
      {...unknown,error:{code:'AGENT_DIALOGUE_CONTROL_TIMEOUT',outcome:'unknown',error:'lost'}},
      {...denied,error:{code:'COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED',outcome:'not-sent',error:'requires approval'}},
    ],skipped:[{...device(5),reason:'stale',message:'not an original recipient'}]};
}

test('background recovery keeps the same report and retries only original devices definitely not sent',async()=>{
  let now=slot.at+60_000;
  const original=report();
  const readArgs:unknown[]=[];
  const retried:unknown[]=[];
  const follow=createScheduledHallFollower({
    now:()=>now,readReport:async(id,at)=>{expect(id).toBe(fanoutId);expect(at).toBe(now);return original;},
    readResults:row=>readArgs.push(row.fanoutId),
    retry:async(args)=>{retried.push(args);},
  });
  const active=()=>true;
  await follow(slot,active);
  expect(readArgs).toEqual([fanoutId]);
  expect(retried).toEqual([]);
  now=slot.at+5*60_000;
  await follow(slot,active);
  expect(retried).toEqual([{fanoutId,question,endpointIds:[device(2).endpointId]}]);
  now+=20_000;
  await follow(slot,active);
  expect(retried).toHaveLength(1);
  now=slot.at+91*60_000;
  await follow(slot,active);
  expect(readArgs).toEqual([fanoutId,fanoutId,fanoutId,fanoutId]);
  expect(retried).toHaveLength(1);
});

test('an expired lead lease or a different stored question cannot read or retry a report',async()=>{
  let leading=true;
  const original=report();
  const denied=()=>{throw Error('unexpected follow-up');};
  const lost=createScheduledHallFollower({
    now:()=>slot.at+5*60_000,
    readReport:async()=>{leading=false;return original;},readResults:denied,retry:denied,
  });
  await lost(slot,()=>leading);
  const different=createScheduledHallFollower({
    now:()=>slot.at+5*60_000,
    readReport:async()=>({...original,question:'다른 질문'}),readResults:denied,retry:denied,
  });
  await different(slot,()=>true);
});

test('existing reports keep their original question and remain recognizable after the prompt changes',()=>{
  const legacy=[question.split('\n')[0],
    '장기기억과 각 프로젝트의 git 기록에서 확인한 것만 쓰고, 확인하지 못한 것은 확인하지 못했다고 적어 주세요. 아무것도 고치지 말고 읽기만 하세요.',
    '세 부분으로 나눠 각 3줄 이내로 답해 주세요.',
    '1. 추진한 일: 이 시간 동안 끝냈거나 진행한 일.',
    '2. 결정할 일: 사람이 정해야 하는 것과 그때 진행할 방향(추천과 이유 한 줄).',
    '3. 진행할 일: 다음 6시간에 할 일.',
    '한 일이 없으면 「이 시간에는 한 일이 없습니다」라고만 답해 주세요.'].join('\n');
  expect(hallReportQuestion(slot,legacy)).toBe(legacy);
  expect(hallReportPeriodEnd(OPS_FANOUT_HEADER+legacy,slot.at)).toBe(slot.at);
  expect(hallReportPeriodEnd(OPS_FANOUT_HEADER+question,slot.at)).toBe(slot.at);
  expect(hallReportPeriodEnd(OPS_FANOUT_HEADER+legacy+'\n추가 입력',slot.at)).toBeNull();
});

test('a dispatched or closed fanout is not counted as a completed answer',()=>{
  const original=report();
  expect(hallAutomationRun(original)).toMatchObject({replied:0,total:5,settled:false});
  const completed=original.devices[0]!;
  original.devices=[
    {...completed,receipt:{...completed.receipt!,state:'completed',result:'검증 완료'}},
    {...original.devices[1]!},
  ];
  expect(hallAutomationRun(original)).toMatchObject({replied:1,total:3,settled:true});
});
