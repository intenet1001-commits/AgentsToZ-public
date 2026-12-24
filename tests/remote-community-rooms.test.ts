import {describe,expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {RemoteCommunityDevice,RemoteCommunityMessage} from '../src/remoteCommunity';
import {normalizeRemoteCommunityState} from '../src/remoteCommunity';
import {REMOTE_COMMUNITY_APPROVED_BADGE,REMOTE_COMMUNITY_WINDOWS_APPROVED_NOTE,receiveBadge} from '../src/RemoteCommunityPanel';
import {remoteCommunityTell,remoteCommunityTwinNote,remoteCommunityTwins} from '../src/remoteCommunityTwins';
import {PHONE_FLOAT_SELECTOR,PHONE_ROOM_ALL,PHONE_ROOM_FLOAT_GAP,PHONE_ROOM_NEWEST_SLACK,observePhoneRoomOwners,phoneCommunityRooms,phoneDeviceRoomKey,phoneRoomHistoryUncertain,phoneRoomAtNewest,phoneRoomInitials,phoneRoomMessages,phoneRoomRevealScroll,phoneRoomSummaries,phoneRoomTone,phoneSeenDevices} from '../src/remoteCommunityRooms';

const dev=(ref:string,name:string,kind:'ops'|'project'='ops'):RemoteCommunityDevice=>({ref,name,kind});
const msg=(seq:number,from:string,text:string,self=false):RemoteCommunityMessage=>({seq,from,self,kind:'chat',text,at:'2026-11-08T00:00:00Z'});

describe('phone rooms come from what the phone already receives',()=>{
  test('a reused name masks device previews, including after its old ref returns, and keeps the public message in the hall',()=>{
    const own=dev('ops-a','같은 이름'),replacement=dev('ops-b','같은 이름'),project=dev('project-a','같은 이름 / 프로젝트','project');
    const initial=observePhoneRoomOwners(new Map(),[project,own]);
    expect(initial.get('같은 이름')).toBe(own.ref);
    expect(observePhoneRoomOwners(initial,[own])).toBe(initial);
    const changed=observePhoneRoomOwners(initial,[replacement]);
    expect(phoneRoomHistoryUncertain(changed,'같은 이름')).toBe(true);
    expect(observePhoneRoomOwners(changed,[own])).toBe(changed);
    const rows=phoneRoomSummaries(phoneCommunityRooms([replacement]),[msg(1,'같은 이름','전체방에서 본 공용 글')],changed);
    expect(rows.map(row=>row.last?.text??null)).toEqual(['전체방에서 본 공용 글',null]);
    expect(observePhoneRoomOwners(new Map(),[replacement,own]).get('같은 이름')).toBeNull();
    const many=Array.from({length:70},(_,i)=>dev('ref-'+i,'이름'+i));
    const bounded=observePhoneRoomOwners(new Map(),many);
    expect(bounded.size).toBe(64);
    expect(phoneRoomHistoryUncertain(bounded,'이름69')).toBe(true);
  });
  test('전체방, then one room per device in list order, named without the endpoint suffix; OPS drives the room',()=>{
    const rooms=phoneCommunityRooms([dev('p3','아젠투지3호-회사 / blog','project'),dev('o2','아젠투지2호 / 아젠투지(OPS)'),dev('o3','아젠투지3호-회사 / 아젠투지(OPS)')]);
    expect(rooms.map(r=>[r.key,r.name,r.device?.ref??null,r.left])).toEqual([
      [PHONE_ROOM_ALL,'전체방',null,false],
      [phoneDeviceRoomKey('아젠투지3호-회사'),'아젠투지3호-회사','o3',false],
      [phoneDeviceRoomKey('아젠투지2호'),'아젠투지2호','o2',false],
    ]);
  });
  test('a device that joins later gets its room; one seen earlier on this screen that left keeps it without an action',()=>{
    let seen=phoneSeenDevices([],[dev('o2','아젠투지2호'),dev('o3','아젠투지3호')]);
    seen=phoneSeenDevices(seen,[dev('o3','아젠투지3호'),dev('o4','아젠투지4호')]);
    const rooms=phoneCommunityRooms([dev('o3','아젠투지3호'),dev('o4','아젠투지4호')],seen);
    expect(rooms.map(r=>[r.name,r.left,!!r.device])).toEqual([['전체방',false,false],['아젠투지3호',false,true],['아젠투지4호',false,true],['아젠투지2호',true,false]]);
    expect(phoneSeenDevices(Array.from({length:70},(_,i)=>'d'+i),[]).length).toBe(64);
  });
});

describe('a device room is that device’s side of the chat',()=>{
  const messages=[msg(1,'아젠투지3호-회사 / 아젠투지(OPS)','배포 끝'),msg(2,'아젠투지2호','윈도우 빌드 중'),msg(3,'아젠투지1호','@아젠투지3호-회사 로그 보내줘',true),
    msg(4,'아젠투지1호','다들 수고',true),msg(5,'아젠투지2호','@아젠투지3호-회사 나도 봤어')];
  const rooms=phoneCommunityRooms([dev('o3','아젠투지3호-회사 / 아젠투지(OPS)'),dev('o2','아젠투지2호')]);
  test('what it said and what was said to it; 전체방 has everything',()=>{
    expect(phoneRoomMessages(messages,rooms[1]!,rooms).map(m=>m.seq)).toEqual([1,3,5]);
    expect(phoneRoomMessages(messages,rooms[0]!,rooms).map(m=>m.seq)).toEqual([1,2,3,4,5]);
  });
  test('only exact or unambiguous leading mentions place text in a device room',()=>{
    const rooms=phoneCommunityRooms([dev('o2','아젠투지2호'),dev('o20','아젠투지20호'),dev('o3','아젠투지3호-회사'),dev('o4','아젠투지3호-집')]);
    const lines=[
      msg(1,'아젠투지1호','@아젠투지2호_옛 기록을 불러줘',true),
      msg(2,'아젠투지1호','@아젠투지20호 확인해 줘',true),
      msg(3,'아젠투지1호','@2호, @3호-회사 상태를 알려 줘',true),
      msg(4,'아젠투지1호','@3호 상태를 알려 줘',true),
      msg(5,'아젠투지1호','본문에 @2호 예시를 적었어',true),
      msg(6,'아젠투지2호 / 아젠투지(OPS)','내 기기에서 확인했어'),
    ];
    expect(rooms.map(item=>phoneRoomMessages(lines,item,rooms).map(line=>line.seq))).toEqual([
      [1,2,3,4,5,6], [3,6], [2], [3], [],
    ]);
  });
  test('verified device history survives a rename and overrides ambiguous legacy names',()=>{
    const changed=dev('a'.repeat(16),'아젠투지 3호');
    const other=dev('b'.repeat(16),'아젠투지 4호');
    const rooms=phoneCommunityRooms([changed,other]);
    const owners=new Map([[changed.name,null],[other.name,other.ref]]);
    const lines=[
      {...msg(1,changed.name,'@아젠투지 4호 확인한 기기의 글'),senderRef:changed.ref},
      {...msg(2,changed.name,'다른 기기가 남긴 이전 글'),senderRef:null},
      msg(3,changed.name,'발신자 없는 예전 형식의 글'),
      {...msg(4,'이전 이름','이름 변경 전의 동일 기기'),senderRef:changed.ref},
      {...msg(5,other.name,'@아젠투지 3호 다른 기기의 글'),senderRef:other.ref},
    ];
    expect(phoneRoomMessages(lines,rooms[1]!,rooms,owners).map(message=>message.seq)).toEqual([1,4]);
    expect(phoneRoomMessages(lines,rooms[2]!,rooms,owners).map(message=>message.seq)).toEqual([5]);
    expect(phoneRoomMessages(lines,rooms[0]!,rooms,owners).map(message=>message.seq)).toEqual([1,2,3,4,5]);
    expect(phoneRoomSummaries(rooms,lines,owners).map(({last})=>last?.text)).toEqual([lines[4]!.text,lines[3]!.text,lines[4]!.text]);
    const left=phoneCommunityRooms([],['아젠투지 3호']);
    expect(phoneRoomMessages(lines,left[1]!,left,new Map([[changed.name,changed.ref]])).map(message=>message.seq)).toEqual([1,3,4]);
  });
  test('the device shape accepts an agreed platform and still rejects internal metadata',()=>{
    const device:RemoteCommunityDevice={ref:'0123456789abcdef',name:'2호',kind:'ops'};
    const base={inside:true,roomId:null,unread:0,members:[],devices:[device],messages:[],nextSeq:0};
    expect(normalizeRemoteCommunityState(base)).not.toBeNull();
    const supported={...base,devices:[{...device,platform:'win32' as const}]};
    expect(normalizeRemoteCommunityState(supported)).toEqual(supported);
    expect(()=>normalizeRemoteCommunityState({...base,devices:[{...device,deviceId:'internal-id'}]})).toThrow();
    // A room still does not use the sender's ledger or request ID.
    const code=readFileSync(join(import.meta.dir,'..','src','remoteCommunityRooms.ts'),'utf8').replace(/\/\*[\s\S]*?\*\//g,'').replace(/\/\/.*$/gm,'');
    expect(code).not.toMatch(/ledger|requestId/);
  });
});

// 2026-12-06 (F5): 2호 read 「OPS 수신 가능」 on the phone while nothing reached it — approved is not online.
describe('the phone says what an approved Windows PC is, not that it can receive now',()=>{
  test('an approved Windows PC reads approved; one that is not reads as before; a Mac has no badge',()=>{
    expect(receiveBadge({platform:'win32',opsReceiveReady:true})).toBe(REMOTE_COMMUNITY_APPROVED_BADGE);
    expect(REMOTE_COMMUNITY_APPROVED_BADGE).toBe('Windows · 작업 받기 승인됨');
    expect(receiveBadge({platform:'win32'})).toBe('수신 준비 중');
    expect(receiveBadge({platform:'darwin'})).toBeNull();
    expect(receiveBadge(null)).toBeNull();
    for(const device of [{platform:'win32' as const,opsReceiveReady:true as const},{platform:'win32' as const},{platform:'linux' as const}])
      expect(receiveBadge(device)).not.toContain('수신 가능');
  });
  test('the approved Windows room adds one line saying the connection is checked when sending, and the badge copy is gone',()=>{
    expect(REMOTE_COMMUNITY_WINDOWS_APPROVED_NOTE).toContain('승인돼 있습니다');
    expect(REMOTE_COMMUNITY_WINDOWS_APPROVED_NOTE).toContain('보내지 않았다고 알려 드립니다');
    expect(REMOTE_COMMUNITY_WINDOWS_APPROVED_NOTE).not.toMatch(/이 기기|준비 중/);
    const panel=readFileSync(join(import.meta.dir,'..','src','RemoteCommunityPanel.tsx'),'utf8');
    expect(panel).not.toContain("'OPS 수신 가능'");
    expect(panel).toContain("{windowsOpsReady&&room.device?.platform==='win32'&&<p data-testid=\"remote-community-room-windows-note\">{REMOTE_COMMUNITY_WINDOWS_APPROVED_NOTE}</p>}");
  });
});

// iPhone 17, TestFlight 2685 (2026-11-09): 전체방 opened on its oldest kept line, from October, because the lines run
// oldest to newest inside a box of their own height and nothing moved the box. The Mac window opens on its newest line.
describe('a phone room opens on its newest line',()=>{
  test('the bottom, within a little slack, is the newest line; a person who scrolled up is not',()=>{
    expect(phoneRoomAtNewest({scrollHeight:2000,scrollTop:1600,clientHeight:400})).toBe(true);
    expect(phoneRoomAtNewest({scrollHeight:2000,scrollTop:1600-PHONE_ROOM_NEWEST_SLACK,clientHeight:400})).toBe(true);
    expect(phoneRoomAtNewest({scrollHeight:2000,scrollTop:1500,clientHeight:400})).toBe(false);
    expect(phoneRoomAtNewest({scrollHeight:2000,scrollTop:0,clientHeight:400})).toBe(false);
    // A box shorter than its height has nothing to scroll.
    expect(phoneRoomAtNewest({scrollHeight:300,scrollTop:0,clientHeight:400})).toBe(true);
  });
  test('device rooms follow their compact box; the hall reveals its newest or just-sent card without making polls move the page',()=>{
    const code=readFileSync(join(import.meta.dir,'..','src','RemoteCommunityPanel.tsx'),'utf8').replace(/\/\*[\s\S]*?\*\//g,'').replace(/\/\/.*$/gm,'');
    // scrollIntoView would end the box at the page's scroll padding whatever floats over its columns.
    expect(code).not.toContain('scrollIntoView');
    expect(code).toContain('ref={messageBox}');
    expect(code).toContain('box.scrollTop=box.scrollHeight');
    expect(code).toContain('if(deviceRoom&&box&&atNewest.current)');
    expect(code).toContain('atNewest.current=phoneRoomAtNewest(event.currentTarget)');
    expect(code).toContain('useLayoutEffect(()=>{atNewest.current=true;reveal.current=visible&&!listOpen;},[room.key,visible,listOpen]);');
    expect(code).toContain('if(!reveal.current||!visible||!loaded||awaitingHall||!box)return;');
    expect(code).toContain('requestAnimationFrame(()=>{\n      const requested=reveal.current;\n      reveal.current=false;');
    expect(code).toContain('const shown=deviceRoom?timeline:row??timeline?.lastElementChild;');
    expect(code).toContain('revision===askRevision.current');
    expect(code).toContain('reveal.current=fanoutId;');
    expect(code).toContain('return ()=>cancelAnimationFrame(frame);');
    expect(code).toContain('document.querySelectorAll(PHONE_FLOAT_SELECTOR)');
    expect(code).toContain('if(by>0)window.scrollBy(0,by);');
  });
});

describe('a room opened under the 아젠투지 호출 dock is moved above it',()=>{
  test('the dock and the tab bar are what floats over the page',()=>{
    expect(PHONE_FLOAT_SELECTOR).toContain('.az-voice-dock:not(.az-voice-dock--fullscreen)');
    expect(PHONE_FLOAT_SELECTOR).toContain('.workspace-navigation');
  });
  test('the newest line ends a gap above the dock, and the box never goes above the ceiling',()=>{
    // iPhone 17 (874pt): the dock's top at 650, the box from 300 to 702 — 64pt to go.
    expect(phoneRoomRevealScroll({boxTop:300,boxBottom:702,floatTop:650,ceiling:8})).toBe(702-(650-PHONE_ROOM_FLOAT_GAP));
    // Already clear of the dock: the page stays.
    expect(phoneRoomRevealScroll({boxTop:200,boxBottom:600,floatTop:650,ceiling:8})).toBe(0);
    expect(phoneRoomRevealScroll({boxTop:200,boxBottom:650-PHONE_ROOM_FLOAT_GAP,floatTop:650,ceiling:8})).toBe(0);
    // A box taller than the room above the dock keeps its top on screen.
    expect(phoneRoomRevealScroll({boxTop:120,boxBottom:900,floatTop:650,ceiling:8})).toBe(112);
    expect(phoneRoomRevealScroll({boxTop:4,boxBottom:900,floatTop:650,ceiling:8})).toBe(0);
  });
});

describe('방 목록 (PLAN §11 M2, Orca Bots list)',()=>{
  const two:RemoteCommunityDevice={ref:'2'.repeat(16),name:'아젠투지2호 / 아젠투지(OPS)',kind:'ops'};
  const three:RemoteCommunityDevice={ref:'3'.repeat(16),name:'아젠투지3호-회사 / 아젠투지(OPS)',kind:'ops'};
  test('each room carries its own last line: the device\'s, a line said to it, or none; one that left keeps its last line',()=>{
    const rooms=phoneCommunityRooms([two,three],['아젠투지9호']);
    const summaries=phoneRoomSummaries(rooms,[
      msg(1,two.name,'빌드   끝냈습니다\n실패 0건'),
      msg(2,'나','@아젠투지3호-회사 지금 뭐 해?',true),
      msg(3,'아젠투지9호 / 아젠투지(OPS)','잠시 나갑니다'),
    ]);
    expect(summaries.map(item=>[item.room.name,item.last?.text??null,item.last?.self??null])).toEqual([
      ['전체방','잠시 나갑니다',false],
      ['아젠투지2호','빌드 끝냈습니다 실패 0건',false],
      ['아젠투지3호-회사','@아젠투지3호-회사 지금 뭐 해?',true],
      ['아젠투지9호','잠시 나갑니다',false],
    ]);
    expect(summaries.at(-1)!.room.left).toBe(true);
    expect(phoneRoomSummaries(phoneCommunityRooms([two]),[]).every(item=>item.last===null)).toBe(true);
  });
  test('the avatar reads the device number, and its colour is a token that stays with the name',()=>{
    expect(['전체방','아젠투지2호','아젠투지3호-회사','회사 맥','Mac'].map(phoneRoomInitials)).toEqual(['전체','2호','3호','회사','Ma']);
    expect(phoneRoomTone('아젠투지2호')).toBe(phoneRoomTone('아젠투지2호'));
    expect(['accent','info','ok','warn']).toContain(phoneRoomTone('아젠투지3호-회사'));
    expect(new Set(['아젠투지1호','아젠투지2호','아젠투지3호','아젠투지4호','아젠투지5호'].map(phoneRoomTone)).size).toBeGreaterThan(1);
  });
  test('the list is beside the chips, closes on a pick, and opening the rooms still lands on 전체방',()=>{
    const panel=readFileSync(join(import.meta.dir,'..','src','RemoteCommunityPanel.tsx'),'utf8');
    expect(panel).toContain("const [listOpen,setListOpen]=useState(false);");
    expect(panel).toContain('reveal.current=visible&&!listOpen');
    expect(panel.match(/onClick=\{\(\)=>selectRoom\(item\)\}/g)).toHaveLength(2);
    expect(panel).toContain('setSelection({key:room.key,name:room.name,ref});setListOpen(false);');
    const css=readFileSync(join(import.meta.dir,'..','src','remote-control-portal.css'),'utf8');
    const block=css.slice(css.indexOf('.remote-community-rooms-bar'),css.indexOf('.remote-community-rooms { display: flex;'));
    expect(block).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });
});

// Audit 2026-12-12 (A-3): a name is not an identity. Two community devices under one name key are two devices on every
// phone screen — warned, told apart, never joined.
describe('community devices that share a name',()=>{
  const win=(ref:string,name:string):RemoteCommunityDevice=>({ref:ref.repeat(16).slice(0,16),name,kind:'ops',platform:'win32'});
  const macDevice=(ref:string,name:string):RemoteCommunityDevice=>({ref:ref.repeat(16).slice(0,16),name,kind:'ops',platform:'darwin'});
  test('two devices whose names differ only by a space stay two rooms, and each says which one it is',()=>{
    const devices=[win('a','아젠투지2호 / 아젠투지(OPS)'),macDevice('b','아젠투지 2호 / 아젠투지(OPS)'),macDevice('c','아젠투지3호-회사')];
    const rooms=phoneCommunityRooms(devices);
    expect(rooms.map(room=>[room.name,room.device?.ref.slice(0,4)??null])).toEqual([['전체방',null],['아젠투지2호','aaaa'],['아젠투지 2호','bbbb'],['아젠투지3호-회사','cccc']]);
    const twins=remoteCommunityTwins(devices,'아젠투지2호');
    expect(twins).toEqual({count:2,identical:1,names:['아젠투지2호','아젠투지 2호']});
    expect(remoteCommunityTwins(devices,'아젠투지 ２호 / 아젠투지(OPS)')?.count).toBe(2);
    expect(remoteCommunityTwins(devices,'아젠투지3호-회사')).toBeNull();
    expect(remoteCommunityTwins(devices,'')).toBeNull();
    // What tells them apart is different for each, and the note names this device.
    expect(remoteCommunityTell(devices[0]!)).toBe('Windows · 구분 aaaa');
    expect(remoteCommunityTell(devices[1]!)).toBe('macOS · 구분 bbbb');
    expect(remoteCommunityTell({ref:'0123456789abcdef'})).toBe('OS 확인 전 · 구분 0123');
    expect(remoteCommunityTwinNote(devices[0]!,twins!)).toBe('이름이 같은 기기가 2대 있습니다(「아젠투지2호」 · 「아젠투지 2호」). 지금 이 기기는 「아젠투지2호」 — Windows · 구분 aaaa입니다. 보내기 전에 어느 기기인지 확인하세요.');
    // A written @ that fits both is placed in neither room: the hall keeps it.
    const lines=[msg(1,'아젠투지1호','@아젠투지2호 빌드 상태 알려줘',true)];
    expect(phoneRoomMessages(lines,rooms[1]!,rooms)).toEqual([]);
    expect(phoneRoomMessages(lines,rooms[2]!,rooms)).toEqual([]);
    expect(phoneRoomMessages(lines,rooms[0]!,rooms)).toHaveLength(1);
  });
  test('two devices written exactly alike share one room key, so that room sends nothing and says why',()=>{
    const devices=[win('a','회사 PC'),win('b','회사 PC')];
    expect(remoteCommunityTwins(devices,'회사 PC')).toEqual({count:2,identical:2,names:['회사 PC']});
    expect(phoneCommunityRooms(devices).filter(room=>room.name==='회사 PC')).toHaveLength(1);
    const panel=readFileSync(join(import.meta.dir,'..','src','RemoteCommunityPanel.tsx'),'utf8');
    // The room's own target is dropped for identical names (fail closed), and a differently written twin keeps its ref with the note.
    expect(panel).toContain("const duplicateOpsName=(name:string)=>(roomTwins(name)?.identical??0)>1;");
    expect(panel).toContain('const ref=duplicateOpsName(room.name)?null:room.device?.ref??null;');
    expect(panel).toContain('!unsupportedDevice&&!duplicateDeviceName?room.device:null');
    expect(panel).toContain('이 방에서는 보내지 않습니다');
    expect(panel).toContain('data-testid="remote-community-room-twin-note"');
    expect(panel).toContain('data-testid="remote-community-room-twin"');
  });
  test('the Workroom 기기 tabs on the phone tell twins apart with the same words',()=>{
    const main=readFileSync(join(import.meta.dir,'..','src','remote-control-portal-main.tsx'),'utf8');
    expect(main).toContain("remoteCommunityTwins(communityDevices,item.name)?` · ${remoteCommunityTell(item)}`:''");
    expect(main).toContain('data-testid="remote-workroom-device-twin"');
    const code=readFileSync(join(import.meta.dir,'..','src','remoteCommunityTwins.ts'),'utf8').replace(/\/\*[\s\S]*?\*\//g,'').replace(/\/\/.*$/gm,'');
    // Display from the list the phone already holds: no request, no new key on the device shape.
    expect(code).not.toMatch(/fetch|transport|requestId|deviceId|endpointId/);
  });
});
