import {describe,expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {
  WORKROOM_DIRECTORY_VIEW_EVENT,WORKROOM_SESSION_OPEN_EVENT,WORKROOM_SESSION_OPEN_TTL_MS,decideWorkroomSessionOpen,requestWorkroomDirectoryView,
  requestWorkroomSessionOpen,takePendingWorkroomDirectoryView,takePendingWorkroomSessionOpen,workroomDirectoryViewRequest,workroomSessionOpenExpired,workroomSessionOpenRequest,
} from '../src/workroomSessionOpenRequest';

/** Browser globals only inside a test, restored at once (tests/workroom-device-selection.test.ts explains why). */
function withBrowser<T>(run:(events:{type:string;detail:unknown}[])=>T):T{
  const scope=globalThis as Record<string,unknown>;
  const had={window:'window'in scope,storage:'sessionStorage'in scope,event:'CustomEvent'in scope};
  const prior={window:scope.window,storage:scope.sessionStorage,event:scope.CustomEvent};
  const store=new Map<string,string>(),events:{type:string;detail:unknown}[]=[];
  scope.CustomEvent=class{type:string;detail:unknown;constructor(type:string,init?:{detail?:unknown}){this.type=type;this.detail=init?.detail;}};
  scope.window={dispatchEvent:(event:{type:string;detail:unknown})=>{events.push(event);return true;}};
  scope.sessionStorage={getItem:(key:string)=>store.has(key)?store.get(key)!:null,setItem:(key:string,value:string)=>{store.set(key,value);},removeItem:(key:string)=>{store.delete(key);}};
  try{return run(events);}
  finally{
    for(const [key,present,value] of [['window',had.window,prior.window],['sessionStorage',had.storage,prior.storage],['CustomEvent',had.event,prior.event]] as const)
      if(present)scope[key]=value;else delete scope[key];
  }
}

const now=1_800_000_000_000;
const snapshot=(key:string,deviceId:string,observedAt:number|null=now)=>({device:{local:key==='local',endpointId:key==='local'?'':key,deviceId},observedAt,sessions:[]});

describe('requestWorkroomSessionOpen (B0)',()=>{
  test('announces one event and leaves one pending value, consumed on read',()=>withBrowser(events=>{
    const request=requestWorkroomSessionOpen({deviceKey:'endpoint-1',deviceId:'owner-1',sessionId:'session-1'},now);
    expect(events.map(event=>event.type)).toEqual([WORKROOM_SESSION_OPEN_EVENT]);
    expect(workroomSessionOpenRequest(events[0]!.detail,now)).toEqual(request);
    expect(takePendingWorkroomSessionOpen(now)).toEqual(request);
    expect(takePendingWorkroomSessionOpen(now)).toBeNull();
  }));
  test('a saved conversation is asked for by its id alone',()=>withBrowser(()=>{
    const request=requestWorkroomSessionOpen({conversationId:'conversation-1'},now);
    expect(request).toMatchObject({conversationId:'conversation-1'});
    expect('sessionId' in request).toBe(false);
    expect(takePendingWorkroomSessionOpen(now+1000)).toEqual(request);
  }));
  test('a pending value older than 30 seconds is dropped, not opened later by surprise',()=>withBrowser(()=>{
    requestWorkroomSessionOpen({deviceKey:'local',deviceId:'local',sessionId:'session-1'},now);
    expect(takePendingWorkroomSessionOpen(now+WORKROOM_SESSION_OPEN_TTL_MS+1)).toBeNull();
    expect(workroomSessionOpenExpired(now,now+WORKROOM_SESSION_OPEN_TTL_MS)).toBe(false);
    expect(workroomSessionOpenExpired(now,now+WORKROOM_SESSION_OPEN_TTL_MS+1)).toBe(true);
    expect(workroomSessionOpenExpired(now,now-5000)).toBe(false);
  }));
  test('a wrong-shaped detail is ignored',()=>{
    expect(workroomSessionOpenRequest(null,now)).toBeNull();
    expect(workroomSessionOpenRequest({deviceKey:'local',deviceId:'local',nonce:1,requestedAt:now},now)).toBeNull();
    expect(workroomSessionOpenRequest({deviceKey:'local',deviceId:'local',sessionId:'a b',nonce:1,requestedAt:now},now)).toBeNull();
    expect(workroomSessionOpenRequest({conversationId:'x'.repeat(201),nonce:1,requestedAt:now},now)).toBeNull();
    expect(workroomSessionOpenRequest({conversationId:'c',nonce:'1',requestedAt:now},now)).toBeNull();
  });
  test('no browser globals: nothing throws',()=>{
    expect(()=>requestWorkroomSessionOpen({conversationId:'c'},now)).not.toThrow();
    expect(takePendingWorkroomSessionOpen(now)).toBeNull();
  });
});

describe('requestWorkroomDirectoryView (B0)',()=>{
  test('asks for 「시간순」 or 「기기별」 only',()=>withBrowser(events=>{
    const request=requestWorkroomDirectoryView('timeline',now);
    expect(events.map(event=>event.type)).toEqual([WORKROOM_DIRECTORY_VIEW_EVENT]);
    expect(workroomDirectoryViewRequest(events[0]!.detail,now)).toEqual(request);
    expect(takePendingWorkroomDirectoryView(now)).toEqual(request);
    expect(takePendingWorkroomDirectoryView(now)).toBeNull();
    expect(workroomDirectoryViewRequest({view:'history',nonce:1,requestedAt:now},now)).toBeNull();
  }));
});

describe('decideWorkroomSessionOpen (B0)',()=>{
  const request={deviceKey:'endpoint-1',deviceId:'owner-1',sessionId:'session-1',requestedAt:now};
  test('waits until that device is listed and read',()=>{
    expect(decideWorkroomSessionOpen(request,[],now).kind).toBe('wait');
    expect(decideWorkroomSessionOpen(request,[snapshot('endpoint-1','owner-1',null)],now).kind).toBe('wait');
  });
  test('opens the owner it was asked for',()=>{
    const decided=decideWorkroomSessionOpen(request,[snapshot('local','local'),snapshot('endpoint-1','owner-1')],now);
    expect(decided.kind).toBe('open');
    if(decided.kind==='open')expect(decided.snapshot.device.deviceId).toBe('owner-1');
  });
  test('refuses a replaced owner under the same endpoint and keeps the request',()=>{
    const decided=decideWorkroomSessionOpen(request,[snapshot('endpoint-1','replacement-owner')],now);
    expect(decided).toEqual({kind:'refuse',message:'요청한 기기의 원래 소유자를 현재 목록에서 확인하지 못했습니다. 요청은 보존했습니다.'});
  });
  test('a same session id on another device is never chosen',()=>{
    expect(decideWorkroomSessionOpen({...request,deviceKey:'local',deviceId:'local'},[snapshot('endpoint-1','owner-1')],now).kind).toBe('wait');
  });
  test('expires after the TTL',()=>expect(decideWorkroomSessionOpen(request,[snapshot('endpoint-1','owner-1')],now+WORKROOM_SESSION_OPEN_TTL_MS+1).kind).toBe('expired'));
});

test('the directory opens a requested session only through openSession (fresh read, owner check, draft kept)',()=>{
  const source=readFileSync(new URL('../src/WorkroomSessionDirectory.tsx',import.meta.url),'utf8');
  expect(source).toContain('decideWorkroomSessionOpen(openRequest,snapshots)');
  expect(source).toContain('void openSessionRef.current(decision.snapshot,session);');
  expect(source).toContain('takePendingWorkroomSessionOpen()');
});
