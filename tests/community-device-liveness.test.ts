import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {AGENT_DIALOGUE_HEARTBEAT_MS,COMMUNITY_DEVICE_STALE_MS,communityDeviceLastSeen,communityDeviceLastSignal,communityDeviceSignals,communityDeviceStale,communityStaleDevices} from '../src/communityDeviceLiveness';
import {communityDeviceTell,communityDeviceTwinNote,communityDeviceTwins} from '../src/communityDeviceTwins';
import {observedLine,READING_STALE_MS} from '../src/readingFreshness';

const now=Date.parse('2026-10-31T00:10:00.000Z');
const ago=(ms:number)=>new Date(now-ms).toISOString();

test('a device is stale only after missing at least two heartbeats', ()=>{
  expect(COMMUNITY_DEVICE_STALE_MS).toBe(3*AGENT_DIALOGUE_HEARTBEAT_MS);
  expect(communityDeviceStale(ago(AGENT_DIALOGUE_HEARTBEAT_MS+60_000),now)).toBe(false);
  expect(communityDeviceStale(ago(COMMUNITY_DEVICE_STALE_MS),now)).toBe(false);
  expect(communityDeviceStale(ago(COMMUNITY_DEVICE_STALE_MS+1),now)).toBe(true);
  // Nothing known is not called stale: an older host that never sent lastSeenAt keeps its ordinary tab.
  expect(communityDeviceStale(null,now)).toBe(false);
  expect(communityDeviceStale(undefined,now)).toBe(false);
  expect(communityDeviceStale('어제',now)).toBe(false);
});

test('the last-seen words are relative minutes, hours, then days', ()=>{
  expect(communityDeviceLastSeen(ago(42*60_000),now)).toBe('마지막 42분 전');
  expect(communityDeviceLastSeen(ago(5*3_600_000+59*60_000),now)).toBe('마지막 5시간 전');
  expect(communityDeviceLastSeen(ago(47*3_600_000),now)).toBe('마지막 47시간 전');
  expect(communityDeviceLastSeen(ago(3*86_400_000),now)).toBe('마지막 3일 전');
  // A clock a little ahead of the server never reads as 「-1분 전」.
  expect(communityDeviceLastSeen(new Date(now+30_000).toISOString(),now)).toBe('마지막 0분 전');
});

test('the live 2호 row from the readiness check reads as no answer, 1호 does not', ()=>{
  const at=Date.parse('2026-10-30T15:07:00.000Z');
  const devices=[
    {endpointId:'e-2',lastSeenAt:'2026-10-29T18:03:11Z'},
    {endpointId:'e-1',lastSeenAt:'2026-10-30T14:57:43Z'},
    {endpointId:'e-x',lastSeenAt:null},
  ];
  expect(communityStaleDevices(devices,at)).toEqual({'e-2':'마지막 21시간 전'});
});

test('the Workroom device tabs mark a stale device, keep it selectable and count it in the chat line', ()=>{
  const source=readFileSync(new URL('../src/WorkroomDeviceSwitch.tsx',import.meta.url),'utf8');
  expect(source).toContain("import {communityStaleDevices} from './communityDeviceLiveness';");
  expect(source).toContain('data-stale={stale[item.endpointId]?\'true\':undefined}');
  expect(source).toContain(' · 응답 없음 · {stale[item.endpointId]}');
  expect(source).toContain('data-testid="workroom-device-stale-note"');
  expect(source).toContain('응답 없음 ${staleCount}개');
  // Stale is a label, never a lock: the tab has no disabled state, and the list does not drop the device.
  // 2026-11-30: a non-Mac device (Windows 2호) renders its own disabled 「준비 중」 chip; that is a platform rule, not staleness.
  // The Mac branch — the one that carries data-stale — must stay clickable.
  const rows=source.slice(source.indexOf('{devices.map(item=>'),source.indexOf('</button>;})}'));
  const macTab=rows.slice(rows.indexOf(':<button'));
  expect(rows).toContain('communityDeviceNotMac(item.platform)');
  expect(macTab).toContain("data-stale={stale[item.endpointId]?'true':undefined}");
  expect(macTab).toContain('onClick={()=>choose(item.endpointId)}');
  expect(macTab).not.toContain('disabled');
  const server=readFileSync(new URL('../api-server.ts',import.meta.url),'utf8');
  expect(server).toContain('},AGENT_DIALOGUE_HEARTBEAT_MS);\n(agentDialogueMaintenanceTimer as any).unref?.();');
});

// 2026-10-31 click QA: 「대화 세션 → 기기」 showed a sleeping 2호 as 「확인 아직 확인하지 않음」 until its list timed out.
// Browser proof: tests/workroom-session-directory.e2e.mjs `stale-device-label`.
test('the session directory marks a stale device with the same rule, keeps it listed and counts it in the chat line', ()=>{
  const source=readFileSync(new URL('../src/WorkroomSessionDirectory.tsx',import.meta.url),'utf8');
  expect(source).toContain("import {communityStaleDevices} from './communityDeviceLiveness';");
  expect(source).toContain('const stale=useMemo(()=>communityStaleDevices(devices,now),[devices,now]);');
  expect(source).toContain('data-testid="session-directory-device-stale"');
  expect(source).toContain('data-testid="session-directory-device-stale-note"');
  expect(source).toContain('응답 없음 ${staleCount}개');
});

// Audit 2026-12-12 (A-4, D-13): the heartbeat is ten minutes apart and a device is called stale only after thirty, so a
// tab with nothing beside it could be half an hour old. The last signal is said for every device, from the list on screen.
test('every listed device says how old its last signal is; an unknown heartbeat says nothing', ()=>{
  expect(communityDeviceLastSignal(ago(20_000),now)).toBe('마지막 신호 방금');
  expect(communityDeviceLastSignal(ago(7*60_000),now)).toBe('마지막 신호 7분 전');
  expect(communityDeviceLastSignal(ago(3*3_600_000),now)).toBe('마지막 신호 3시간 전');
  expect(communityDeviceLastSignal(new Date(now+30_000).toISOString(),now)).toBe('마지막 신호 방금');
  expect([communityDeviceLastSignal(null,now),communityDeviceLastSignal(undefined,now),communityDeviceLastSignal('어제',now)]).toEqual([null,null,null]);
  expect(communityDeviceSignals([{endpointId:'e-1',lastSeenAt:ago(60_000)},{endpointId:'e-2',lastSeenAt:ago(40*60_000)},{endpointId:'e-x',lastSeenAt:null}],now))
    .toEqual({'e-1':'마지막 신호 1분 전','e-2':'마지막 신호 40분 전'});
});

test('devices that share a name are told apart by OS and device ID, counted by device, and never merged', ()=>{
  const a={endpointId:'e-a',deviceId:'aaaa1111-0000-4000-8000-000000000001',displayName:'아젠투지2호 / 아젠투지(OPS)',platform:'win32' as const};
  const b={endpointId:'e-b',deviceId:'bbbb2222-0000-4000-8000-000000000002',displayName:'아젠투지 2호 / 아젠투지(OPS)',platform:'darwin' as const};
  const c={endpointId:'e-c',deviceId:'cccc3333-0000-4000-8000-000000000003',displayName:'아젠투지 3호 / 아젠투지(OPS)',platform:null};
  const twins=communityDeviceTwins([a,b,c],'아젠투지 1호');
  expect(twins).toEqual({'e-a':{count:2,withSelf:false,tell:'Windows · 기기 aaaa1111'},'e-b':{count:2,withSelf:false,tell:'macOS · 기기 bbbb2222'}});
  expect(communityDeviceTell(c)).toBe('OS 확인 전 · 기기 cccc3333');
  // This Mac's own name counts: 「아젠투지 3호」 here and there are two devices under one name.
  expect(communityDeviceTwins([c],'아젠투지3호 / 아젠투지(OPS)')).toEqual({'e-c':{count:2,withSelf:true,tell:'OS 확인 전 · 기기 cccc3333'}});
  // Two endpoints of one device are one device, not a twin of itself.
  expect(communityDeviceTwins([a,{...a,endpointId:'e-a2'}],'')).toEqual({});
  expect(communityDeviceTwins([a,b,c],null)).toHaveProperty('e-a');
  expect(communityDeviceTwinNote('아젠투지2호',twins['e-a']!)).toBe('이름이 같은 기기가 2대 있습니다. 지금 고른 「아젠투지2호」은(는) Windows · 기기 aaaa1111입니다. 보내기 전에 어느 기기인지 확인하세요.');
  expect(communityDeviceTwinNote('아젠투지 3호',{count:2,withSelf:true,tell:'x'})).toContain('2대 있습니다(이 기기 포함)');
});

test('the Workroom device tabs and the session directory show both without a read or a timer of their own', ()=>{
  const tabs=readFileSync(new URL('../src/WorkroomDeviceSwitch.tsx',import.meta.url),'utf8');
  // Worked out when the list arrives, like the stale map: the existing refresh is the only clock.
  expect(tabs).toContain('const heard=communityDeviceSignals(result.devices,Date.now());');
  expect(tabs).toContain('const twins=useMemo(()=>communityDeviceTwins(devices,props.deviceName),[devices,props.deviceName]);');
  expect(tabs).toContain("data-testid={'workroom-device-twin-'+item.deviceId}");
  expect(tabs).toContain('data-testid="workroom-device-twin-note"');
  expect(tabs).toContain('data-testid="workroom-device-signal"');
  // No timer was added for this: the two this file had before (the hub's channel list and the device list) are all it has.
  expect(tabs.match(/setInterval\(/g)?.length).toBe(2);
  // A twin is a label, never a lock: the Mac tab still has no disabled state.
  const rows=tabs.slice(tabs.indexOf('{devices.map(item=>'),tabs.indexOf('</button>;})}'));
  expect(rows.slice(rows.indexOf(':<button'))).not.toContain('disabled');
  const directory=readFileSync(new URL('../src/WorkroomSessionDirectory.tsx',import.meta.url),'utf8');
  expect(directory).toContain('const signals=useMemo(()=>communityDeviceSignals(devices,now),[devices,now]);');
  expect(directory).toContain('const observed=observedLine(snapshot.observedAt,now,observedLabel)');
  expect(directory).toContain('data-testid="session-directory-device-observed" data-stale={observed.stale?\'true\':undefined}');
  expect(directory).toContain('data-testid="session-directory-device-signal"');
  // Likewise here: its 15-second display clock and its list refresh, as before.
  expect(directory.match(/setInterval\(/g)?.length).toBe(2);
  const css=readFileSync(new URL('../src/WorkroomSessionDirectory.css',import.meta.url),'utf8');
  expect(css).toContain('.session-directory-device>header>span[data-stale="true"] { color:var(--warn); font-weight:600; }');
});

test('the directory’s 「확인」 line keeps its words while fresh and says its age once the reading is old', ()=>{
  const clock=(at:number|null)=>at?'오후 07:07:44':'아직 확인하지 않음';
  expect(observedLine(now-60_000,now,clock)).toEqual({text:'확인 오후 07:07:44',stale:false});
  expect(observedLine(now-READING_STALE_MS,now,clock)).toEqual({text:'확인 오후 07:07:44',stale:false});
  expect(observedLine(now-READING_STALE_MS-60_000,now,clock)).toEqual({text:'6분 전 확인 · 오후 07:07:44',stale:true});
  expect(observedLine(now-3*3_600_000,now,clock)).toEqual({text:'3시간 전 확인 · 오후 07:07:44',stale:true});
  // Never read is not 「old」: it says so in its own words.
  expect(observedLine(null,now,clock)).toEqual({text:'확인 아직 확인하지 않음',stale:false});
});
