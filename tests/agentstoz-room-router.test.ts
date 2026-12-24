import {describe,expect,test} from 'bun:test';
import {applyMention,leadingMentions,matchMention,mentionSuggestions,routePreview,routeRoomPost,type RouterDevice} from '../src/agentstozRoomRouter';

const dev=(key:string,name:string,short:string,extra:Partial<RouterDevice>={}):RouterDevice=>
  ({key,name,short,endpointId:'ep-'+key,canAsk:true,canFanout:true,badge:null,...extra});
const D=[
  dev('device:mac3','아젠투지3호-회사','3호-회사'),
  dev('device:win2','아젠투지2호','2호',{canAsk:false,canFanout:false,badge:'Windows · 작업은 아직 못 받음'}),
  dev('device:mac5','아젠투지5호-집','5호-집',{canFanout:false}),
  dev('device:mac6a','아젠투지6호-회사','6호-회사'),
  dev('device:mac6b','아젠투지6호-집','6호-집'),
];
const route=(text:string,mode:'ask'|'task'='ask')=>routeRoomPost({text,devices:D,mode});
const keys=(r:ReturnType<typeof route>)=>r.ok?r.targets.map(t=>t.key):r.reason;

describe('who a 전체방 post is for',()=>{
  test.each([
    ['@3호 빌드 상태 알려줘',['device:mac3']],
    ['@3호-회사 빌드',['device:mac3']],
    ['@아젠투지3호-회사 빌드',['device:mac3']],
    ['@ 3호 빌드','unknown'],
    ['@3호, @5호 오늘 할 일',['device:mac3','device:mac5']],
    ['@3호 @3호-회사 중복',['device:mac3']],
    ['@모두 오늘 할 일',['device:mac3','device:mac6a','device:mac6b']],
    ['오늘 할 일',['device:mac3','device:mac6a','device:mac6b']],
    ['빌드 끝나면 @3호에게 알려줘',['device:mac3','device:mac6a','device:mac6b']],
    ['@6호 상태','ambiguous'],
    ['@7호 상태','unknown'],
    ['@2호 상태','not-receiving'],
    ['@3호','empty'],
    ['   ','empty'],
  ] as const)('%s',(text,want)=>{expect(keys(route(text))).toEqual(want as never);});

  test('the text sent is what follows the mentions; a mention later in the text stays in it',()=>{
    const r=route('@3호  빌드 상태 알려줘 @5호 말고');
    expect(r.ok&&r.text).toBe('빌드 상태 알려줘 @5호 말고');
    expect(r.ok&&r.implicit).toBe(false);
    expect(route('그냥 질문').ok&&(route('그냥 질문') as {implicit:boolean}).implicit).toBe(true);
  });
  test('explicitly named, a quiet Mac is asked (the sidecar allows named endpoints); a device that cannot receive is refused by name',()=>{
    expect(keys(route('@5호 상태'))).toEqual(['device:mac5']);
    const no=route('@2호 상태');
    expect(!no.ok&&no.message).toContain('2호 · Windows · 작업은 아직 못 받음');
    expect(!no.ok&&no.message).not.toMatch(/오류|실패|막힘|거절/);
  });
  test('ambiguous names stop with the choices, never a silent pick',()=>{
    const r=route('@6호 상태');
    expect(!r.ok&&r.choices?.map(c=>c.short)).toEqual(['6호-회사','6호-집']);
  });
  test('work goes to exactly one device',()=>{
    expect(keys(route('@3호 빌드해 줘','task'))).toEqual(['device:mac3']);
    expect(keys(route('@3호 @5호 빌드해 줘','task'))).toBe('task-many');
    expect(keys(route('빌드해 줘','task'))).toBe('task-many');
    expect(keys(route('@모두 빌드해 줘','task'))).toBe('task-many');
  });
  test('no device to ask',()=>{
    expect(keys(routeRoomPost({text:'안녕',devices:[D[1]!],mode:'ask'}))).toBe('no-targets');
  });
  test('more than eight mentions is refused',()=>{
    expect(keys(route(Array.from({length:9},()=>'@3호').join(' ')+' 질문'))).toBe('too-many');
  });
});

describe('composer help',()=>{
  test('leading mentions parse only at the start',()=>{
    expect(leadingMentions('@1호 @3호 hi @5호')).toEqual({mentions:['1호','3호'],rest:'hi @5호'});
    expect(leadingMentions('hi')).toEqual({mentions:[],rest:'hi'});
  });
  test('seat prefix matches only at a separator',()=>{
    expect(matchMention('3',D)).toEqual([]);
    expect(matchMention('3호',D).map(d=>d.key)).toEqual(['device:mac3']);
    expect(matchMention('3호-회사',D).map(d=>d.key)).toEqual(['device:mac3']);
  });
  test('suggestions follow the mention being typed and skip devices that cannot receive',()=>{
    expect(mentionSuggestions('@',D).map(s=>s.label)).toEqual(['3호-회사','5호-집','6호-회사','6호-집','모두']);
    expect(mentionSuggestions('@6',D).map(s=>s.label)).toEqual(['6호-회사','6호-집']);
    expect(mentionSuggestions('@3호 @',D).map(s=>s.label)).toContain('5호-집');
    expect(mentionSuggestions('@3호 빌드',D)).toEqual([]);
    expect(applyMention('@3호 @6','6호-집')).toBe('@3호 @6호-집 ');
  });
  test('the preview names who receives it',()=>{
    expect(routePreview(route('@3호 상태'))).toBe('받는 기기: 3호-회사');
    expect(routePreview(route('상태'))).toMatch(/^받는 기기: 물을 수 있는 OPS 모두\(3호-회사, 6호-회사, 6호-집\)/);
    expect(routePreview(route('@3호 빌드해 줘','task'))).toBe('받는 기기: 3호-회사 · 그 기기 방에 작업으로 남습니다');
  });
});

describe('resolve_target for a device (P2 4(c))',()=>{
  const {resolveRoomDevice,routerDevicesFromControlList}=require('../src/agentstozRoomRouter') as typeof import('../src/agentstozRoomRouter');
  const now=Date.parse('2026-11-29T00:00:00Z'),seen=new Date(now-60_000).toISOString();
  const list=routerDevicesFromControlList([
    {endpointId:'11111111-1111-4111-8111-111111111111',deviceId:'mac3',displayName:'아젠투지3호-회사 / 아젠투지(OPS)',kind:'ops',lastSeenAt:seen,platform:'darwin'},
    {endpointId:'22222222-2222-4222-8222-222222222222',deviceId:'win2',displayName:'아젠투지2호',kind:'ops',lastSeenAt:seen,platform:'win32'},
    {endpointId:'33333333-3333-4333-8333-333333333333',deviceId:'mac3b',displayName:'아젠투지3호-집',kind:'ops',lastSeenAt:seen,platform:'darwin'}],now);
  test('a seat name, the short name or an @ form resolves; two seat matches return choices',()=>{
    const r=resolveRoomDevice('@3호-회사',list);
    expect(r).toMatchObject({ok:true,resolution:{kind:'device',label:'3호-회사',deviceId:'mac3',endpointId:'11111111-1111-4111-8111-111111111111',canReceive:true}});
    expect(resolveRoomDevice('3호',list)).toMatchObject({ok:false,code:'TARGET_ALIAS_AMBIGUOUS'});
    expect((resolveRoomDevice('3호',list) as {candidates:unknown[]}).candidates).toHaveLength(2);
  });
  test('an authenticated Windows OPS is eligible for both named routing and device resolution',()=>{
    const endpointId='22222222-2222-4222-8222-222222222222';
    const devices=routerDevicesFromControlList([{endpointId,deviceId:'win2',displayName:'아젠투지2호',kind:'ops',
      lastSeenAt:seen,platform:'win32',opsReceiveReady:true}],now);
    expect(resolveRoomDevice('2호',devices)).toMatchObject({ok:true,resolution:{endpointId,canReceive:true}});
    expect(routeRoomPost({text:'@2호 빌드 상태',mode:'task',devices})).toMatchObject({ok:true,targets:[{endpointId}]});
  });
  test('a Windows PC resolves as a device that cannot receive, and unknown names or 모두 are not devices',()=>{
    expect(resolveRoomDevice('2호',list)).toMatchObject({ok:true,resolution:{kind:'device',label:'2호',canReceive:false}});
    expect(resolveRoomDevice('ShadowLoop',list)).toBeNull();
    expect(resolveRoomDevice('모두',list)).toBeNull();
  });
});

test('the 선임 preview says a question stays read-only and only a task is split (persona audit P3)', () => {
  const senior = {state: 'held' as const, self: false, deviceKey: 'device:mac3', label: '1호'};
  const ask = routePreview(routeRoomPost({text: '빌드 번호 알려줘', devices: D, mode: 'ask', senior}));
  expect(ask).toContain('선임(1호)이 읽기만 하며 답합니다');
  expect(ask).not.toContain('나눠 맡깁니다');
  expect(routePreview(routeRoomPost({text: '빌드해 줘', devices: D, mode: 'task', senior}))).toContain('나눠 맡깁니다');
});
