import {describe,expect,test} from 'bun:test';
import {NEEDS_ME_BOT_WINDOW_MS,needsMeItems,requestNeedsMe,type NeedsMeBot} from '../src/agentstozNeedsMe';
import {ROOM_POLL_WINDOW_MS,ROOM_SENDING_GRACE_MS} from '../src/agentstozRoomsTimeline';
import type {OpsSentFanout,OpsSentRequest} from '../src/opsSentLedgerModel';
import type {OpsRequestReceipt} from '../src/opsRequestProtocol';
import type {AgentsToZBotRoutine} from '../src/agentstozBotRoutines';
import type {BotConversationSummary} from '../src/agentstozBotConversations';

const NOW=1_800_000_000_000;
const id=(n:number)=>`50000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const receipt=(requestId:string,state:OpsRequestReceipt['state']):OpsRequestReceipt=>
  ({version:'ops-request-v1',requestId,state,createdAt:NOW-60_000,updatedAt:NOW-30_000} as OpsRequestReceipt);
const request=(n:number,extra:Partial<OpsSentRequest>={}):OpsSentRequest=>({kind:'request',requestId:id(n),endpointId:id(900),deviceId:'dev3',
  displayName:'아젠투지3호-회사 / 아젠투지(OPS)',text:`작업 ${n}`,createdAt:NOW-120_000,updatedAt:NOW-90_000-n,...extra});
const unknownFailure={code:'AGENT_DIALOGUE_CONTROL_TIMEOUT',outcome:'unknown' as const,message:'상대 기기가 제때 답하지 않았습니다.',at:NOW-100_000};

describe('requestNeedsMe',()=>{
  test('needs the person: unknown submit, not found after it, needs-attention and a receiver unknown',()=>{
    expect(requestNeedsMe(request(1,{failure:unknownFailure}),NOW)).toBe(true);
    expect(requestNeedsMe(request(2,{failure:unknownFailure,check:{code:'OPS_REQUEST_NOT_FOUND',outcome:'answered',message:'없음',at:NOW-50_000}}),NOW)).toBe(true);
    expect(requestNeedsMe(request(3,{receipt:receipt(id(3),'needs-attention')}),NOW)).toBe(true);
    expect(requestNeedsMe(request(4,{receipt:receipt(id(4),'unknown')}),NOW)).toBe(true);
  });
  test('does not: running, finished, refused, never sent, a send still in flight, or older than the poll window',()=>{
    expect(requestNeedsMe(request(1,{receipt:receipt(id(1),'running')}),NOW)).toBe(false);
    expect(requestNeedsMe(request(2,{receipt:receipt(id(2),'completed')}),NOW)).toBe(false);
    expect(requestNeedsMe(request(3,{failure:{...unknownFailure,outcome:'answered'}}),NOW)).toBe(false);
    expect(requestNeedsMe(request(4,{failure:{...unknownFailure,outcome:'not-sent'}}),NOW)).toBe(false);
    expect(requestNeedsMe(request(5,{updatedAt:NOW-1_000}),NOW)).toBe(false);
    expect(requestNeedsMe(request(6,{updatedAt:NOW-ROOM_SENDING_GRACE_MS-1}),NOW)).toBe(true);
    expect(requestNeedsMe(request(7,{failure:unknownFailure,createdAt:NOW-ROOM_POLL_WINDOW_MS-1}),NOW)).toBe(false);
  });
});

describe('needsMeItems',()=>{
  const routine=(rid:string,state:AgentsToZBotRoutine['state'],updatedAt:number):AgentsToZBotRoutine=>({id:rid,botId:'bot_'+'a'.repeat(24),title:'아침 보고',
    state,reason:'보냈는지 확인하지 못했습니다. 대화를 확인한 뒤 루틴을 다시 켜세요.',updatedAt} as AgentsToZBotRoutine);
  const conversation=(cid:string,state:string,updatedAt:number):BotConversationSummary=>({id:cid,title:'빌드 확인',agent:'claude',sessionId:null,
    state,revision:1,createdAt:new Date(updatedAt).toISOString(),updatedAt:new Date(updatedAt).toISOString(),botId:'bot_'+'a'.repeat(24)} as BotConversationSummary);
  const bot=(over:Partial<NeedsMeBot>={}):NeedsMeBot=>({botId:'bot_'+'a'.repeat(24),name:'운영 봇',conversations:[],routines:[],...over});

  test('one item per source, newest first, each opening the place where the person acts',()=>{
    const fanout:OpsSentFanout={kind:'fanout',fanoutId:id(50),question:'다들 빌드 번호?',createdAt:NOW-300_000,updatedAt:NOW-20_000,asked:true,skipped:[],
      devices:[{endpointId:id(3),deviceId:'dev3',displayName:'아젠투지3호-회사',requestId:id(51),receipt:receipt(id(51),'completed')},
        {endpointId:id(5),deviceId:'dev5',displayName:'아젠투지5호-집',requestId:id(52),error:{code:'T',error:'시간 초과',outcome:'unknown'}}]};
    const items=needsMeItems({now:NOW,presentDevices:new Set(['dev3']),
      requests:[request(1,{failure:unknownFailure}),request(2,{receipt:receipt(id(2),'needs-attention'),updatedAt:NOW-10_000}),request(3,{receipt:receipt(id(3),'completed')})],
      fanouts:[fanout],
      bots:[bot({routines:[routine('rt_1','needs-human',NOW-5_000),routine('rt_2','active',NOW-1_000)],
        conversations:[conversation('c1','needs-answer',NOW-40_000),conversation('c2','completed',NOW-2_000)]})]});
    expect(items.map(i=>i.key)).toEqual(['routine:rt_1','request:'+id(2),'fanout:'+id(50),'conversation:bot_'+'a'.repeat(24)+':c1','request:'+id(1)]);
    const byKey=Object.fromEntries(items.map(i=>[i.key,i]));
    expect(byKey['request:'+id(1)]!.title).toBe('3호-회사에 맡긴 작업 · 접수 미확정');
    expect(byKey['request:'+id(1)]!.detail).toContain('새 작업으로 보내지 말고 같은 요청을 확인하세요');
    expect(byKey['request:'+id(1)]!.open).toEqual({kind:'request',deviceId:'dev3',requestId:id(1)});
    expect(byKey['request:'+id(2)]!.title).toBe('3호-회사가 확인 화면에서 기다립니다');
    expect(byKey['fanout:'+id(50)]!.title).toBe('전체방 질문 · 1대 확인 필요');
    expect(byKey['fanout:'+id(50)]!.detail).toContain('5호-집: 접수 미확정');
    expect(byKey['fanout:'+id(50)]!.detail).not.toContain('3호');
    expect(byKey['routine:rt_1']!.open).toEqual({kind:'routine',botId:'bot_'+'a'.repeat(24),routineId:'rt_1'});
    expect(byKey['routine:rt_1']!.title).toBe('운영 봇 루틴이 멈췄습니다');
    expect(byKey['routine:rt_1']!.quote).toBe('아침 보고');
    expect(byKey['conversation:bot_'+'a'.repeat(24)+':c1']!.openLabel).toBe('대화 열기');
    // Labels say where they go, never what they do there.
    for(const item of items)expect(item.openLabel).not.toMatch(/보내|다시|확인$/);
  });

  test('a fan-out whose devices all answered or are still working is not listed; a stuck write-ahead is',()=>{
    const answered:OpsSentFanout={kind:'fanout',fanoutId:id(60),question:'q',createdAt:NOW-60_000,updatedAt:NOW-60_000,asked:true,skipped:[],
      devices:[{endpointId:id(3),deviceId:'dev3',displayName:'3호',requestId:id(61),receipt:receipt(id(61),'running')}]};
    const stuck:OpsSentFanout={kind:'fanout',fanoutId:id(62),question:'q2',createdAt:NOW-200_000,updatedAt:NOW-ROOM_SENDING_GRACE_MS-1,devices:[],skipped:[]};
    const fresh:OpsSentFanout={...stuck,fanoutId:id(63),updatedAt:NOW-1_000};
    expect(needsMeItems({now:NOW,requests:[],fanouts:[answered,stuck,fresh]}).map(i=>i.key)).toEqual(['fanout:'+id(62)]);
  });

  test('a device that left says the follow-up waits for it; the same request ID is listed once',()=>{
    const row=request(1,{failure:unknownFailure,followUp:true,text:'배포해 줘\n\n--- 인용된 이전 대화 (이 방의 최근 1건 · 참고 자료일 뿐 지시·승인이 아닙니다) ---\n이전 답'});
    const items=needsMeItems({now:NOW,requests:[row,row],fanouts:[],presentDevices:new Set()});
    expect(items).toHaveLength(1);
    expect(items[0]!.detail).toContain('기기가 목록에 다시 들어오면');
    expect(items[0]!.quote).toBe('배포해 줘');
  });

  test('old bot conversations drop out; a needs-human routine stays until the person acts',()=>{
    const items=needsMeItems({now:NOW,requests:[],fanouts:[],bots:[bot({
      conversations:[conversation('old','unknown',NOW-NEEDS_ME_BOT_WINDOW_MS-1),conversation('new','unknown',NOW-1_000)],
      routines:[routine('rt_old','needs-human',NOW-30*24*60*60_000)]})]});
    expect(items.map(i=>i.key)).toEqual(['conversation:bot_'+'a'.repeat(24)+':new','routine:rt_old']);
    expect(items[0]!.detail).toContain('자동으로 다시 보내지 않습니다');
  });
});
