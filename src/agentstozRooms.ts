import {BOT_ID_PATTERN} from './agentstozBotContract';
import {communityDeviceLastSeen,communityDeviceLastSignal,communityDeviceStale} from './communityDeviceLiveness';
import {deviceNameKey,deviceNameKeyCounts} from './deviceNameKey';
import {unavailableOpsReceiverPlatform,type CommunityDevicePlatform} from './communityDevicePlatform';
import {communityDeviceLabel} from './workroomDeviceLabel';
import {opsSentSettled,type OpsSentFanout,type OpsSentRequest} from './opsSentLedgerModel';
import {botActivity,hallOpenFanouts,ROOM_FANOUT_MAX_DEVICES,ROOM_POLL_WINDOW_MS,type BotActivity} from './agentstozRoomsTimeline';
import {mainLinkRestartText} from './mainLinkRestartNotice';
import {WINDOWS_OPS_DOT_BADGE_LINE,WINDOWS_OPS_STEPS_TITLE,windowsOpsPeerNote,windowsOpsReceiveSteps,type WindowsOpsPeerReason} from './windowsOpsReceiver';

/**
 * The rooms of the 「아젠투지 대화」 window (2026-11-07): 전체방, this device, and one room per other community device.
 *
 * Rooms are built from the community device list every time it is read. No device is written down here, so a device that
 * joins later gets its room on the next read, and a device that left keeps its room only while this Mac still holds
 * requests it sent there (「목록에 없음」, history only). A room is keyed by deviceId: the same device keeps its room when
 * its endpoint changes.
 *
 * A Windows room follows the host's authenticated OPS readiness. Browser-safe: no node imports.
 */
export const ROOM_ALL='all',ROOM_SELF='self',ROOM_CEO='ceo',ROOM_BOTS='bots',ROOM_CREATE_BOT='bot-create';
export const deviceRoomKey=(deviceId:string)=>'device:'+deviceId;
const DEVICE_ID=/^[A-Za-z0-9_-]{1,128}$/;
/** The window accepts device rooms, local bots and the shared CEO profile. */
export function parseRoomKey(value:unknown):string{
  if(value===ROOM_ALL||value===ROOM_SELF||value===ROOM_CEO||value===ROOM_BOTS||value===ROOM_CREATE_BOT)return value;
  if(typeof value==='string'&&BOT_ID_PATTERN.test(value))return value;
  return typeof value==='string'&&value.startsWith('device:')&&DEVICE_ID.test(value.slice(7))?value:ROOM_ALL;
}

export interface RoomDevice {endpointId:string;deviceId:string;displayName:string;kind:'ops'|'project';lastSeenAt:string|null;platform?:CommunityDevicePlatform|null;opsReceiveReady?:true;
  /**
   * What this Mac's last OPS send to the device saw within two minutes (agentDialogueHost.controlDevicesWithRoutes, 2026-12-06):
   * a heartbeat in the database does not mean a relay route reaches it. Display only; absent on the phone and in the router.
   */
  route?:'recent-response'|'recent-unreachable';
  /**
   * Why a Windows PC cannot take OPS work, as this Mac's last signed-directory check saw it (2026-12-06, windowsOpsReceiver.ts).
   * Display only, window only; absent on the phone, in the router, and when the PC is open.
   */
  opsReceiveBlocked?:WindowsOpsPeerReason}
/** The ordered steps under a Windows room that cannot take work yet, with what the dot and the badge mean. */
export interface RoomSteps {title:string;items:readonly string[];legend:string}
/**
 * - `ready`: a supported receiver. `os-unconfirmed`: its app has not reported an OS yet (older build); sending is allowed, as the sidecar
 *   allows it, and a device that cannot receive answers with its reason.
 * - `preparing`: a Windows PC without authenticated readiness or a Linux device.
 * - `left`: no longer in the community list; this Mac still holds what it sent there.
 */
export type RoomStatus='ready'|'os-unconfirmed'|'preparing'|'left';
export interface AgentstozRoom {
  key:string;kind:'all'|'self'|'device';name:string;
  deviceId?:string;
  /** The device's current endpoint; absent when it left the list. */
  endpointId?:string;
  platform?:CommunityDevicePlatform|null;
  status?:RoomStatus;
  /** Whether the composer may send. Mirrors the sidecar's own refusal; each send is still checked again there. */
  canAsk:boolean;
  /**
   * Whether 「모든 OPS에 묻기」 would ask this device: the sidecar's own skip rules (src/opsRequestFanout.ts) — an OPS,
   * a Mac (or OS not reported yet), heard from within the stale bound, and within the per-question cap.
   */
  canFanout:boolean;
  /** Why 「모든 OPS에 묻기」 leaves this device out, in a few words; null when it is asked or cannot take OPS work at all. */
  fanoutSkip:string|null;
  /** A short word beside the name in the list, or null. */
  badge:string|null;
  /** The sentence under the room's title, or null. */
  note:string|null;
  /** A Windows PC that cannot take OPS work yet: what opens it, in order. Absent elsewhere. */
  steps?:RoomSteps;
  /** 「마지막 N분 전」 while the device has been quiet past the community's stale bound. Never blocks a send. */
  quiet:string|null;
  /**
   * 「마지막 신호 7분 전」 for a listed device, always — the heartbeat is ten minutes apart, so the dot alone can be half an
   * hour old (audit 2026-12-12, D-13). Null for 전체방, this device, a device that left, or an unreadable heartbeat.
   * No read: the time is already in the list this window holds.
   */
  signal:string|null;
  /**
   * Another room has the same name under the comparison key (src/deviceNameKey.ts): what tells this one apart. A name is
   * not an identity, so the rooms are never merged — each stays keyed by its deviceId and sends to its own device.
   */
  twin:string|null;
  /**
   * Requests (or fan-outs, for 전체방) sent from here in the last day whose outcome is not settled yet. Older ones stay
   * listed in the room with their same-ID buttons, but nothing reads them by itself any more, so they no longer count.
   * 전체방 counts only the fan-outs it shows and reads (`hallOpenFanouts`, its newest 20).
   */
  open:number;
  /** 전체방: unread community messages. */
  unread:number;
  /** Joined since this window last listed its devices (per viewer; nothing on the first listing). */
  isNew:boolean;
  /** Device rooms: the bot's dot (쉬는 중·일하는 중·확인 필요·꺼짐), from this Mac's own sent rows of the last day. */
  activity?:BotActivity;
}
const PLATFORM_NAME:Record<CommunityDevicePlatform,string>={darwin:'macOS',win32:'Windows',linux:'Linux'};
export const platformName=(platform:CommunityDevicePlatform|null|undefined)=>platform?PLATFORM_NAME[platform]:'OS 확인 전';

/**
 * The banner over the 「아젠투지 대화」 window while this Mac itself must be reopened (2026-12-06, F3): its Main link closed —
 * at an app update, most often — and is not made again until the app is reopened. Until then nothing sent to this Mac
 * arrives, and the sidecar stops asking to be 선임 and hands the lease on. The voice dock shows the same sentence
 * (src/mainLinkRestartNotice.ts); nothing relinks by itself (C21).
 */
export function roomRestartBanner(reason:'app-updated'|'link-lost'|'protocol'):string{
  return mainLinkRestartText(reason);
}
/** The room line for a device this Mac could not reach over the relay within two minutes, though it may still heartbeat. */
export const ROOM_ROUTE_UNREACHABLE_BADGE='대화 연결 없음';
export const ROOM_ROUTE_UNREACHABLE_NOTE='최근 2분 안에 이 기기와 대화 연결을 맺지 못해 보낸 작업이 도착하지 않았습니다. 기기 목록에는 보여도 그 기기의 AgentsToZ가 작업을 받지 못하는 상태일 수 있습니다 — 켜져 있다면 그 기기에서 AgentsToZ를 다시 열어 주세요. 다시 보내면 연결부터 확인합니다.';
export function deviceRoomState(device:Pick<RoomDevice,'kind'|'platform'|'opsReceiveReady'|'route'|'opsReceiveBlocked'>):{status:RoomStatus;canAsk:boolean;badge:string|null;note:string|null;steps?:RoomSteps}{
  const notMac=unavailableOpsReceiverPlatform(device.platform,device.opsReceiveReady);
  // A Windows PC says why this Mac sees it closed and the ordered steps that open it (2026-12-06). It used to blame a missing
  // code signature, which stopped being the reason once signed per-machine builds existed.
  // An approved PC that published only projects needs none of the four registration steps (review F4): its note says what is missing.
  if(notMac&&device.platform==='win32')return {status:'preparing',canAsk:false,badge:`${platformName(device.platform)} · 작업은 아직 못 받음`,
    note:windowsOpsPeerNote(device.opsReceiveBlocked),
    ...(device.opsReceiveBlocked==='project-only'?{}:{steps:{title:WINDOWS_OPS_STEPS_TITLE,items:windowsOpsReceiveSteps('peer'),legend:WINDOWS_OPS_DOT_BADGE_LINE}})};
  if(notMac)return {status:'preparing',canAsk:false,badge:`${platformName(device.platform)} · 작업은 아직 못 받음`,
    note:`${notMac}에서 OPS 작업을 받으려면 이 기기의 인증된 수신 준비 상태가 필요합니다. 커뮤니티 입장은 그대로 유지됩니다.`};
  const projectOnly=device.kind==='project'?' 이 기기는 OPS가 아니라 프로젝트만 커뮤니티에 공개했습니다. 그 기기의 OPS가 받지 못하면 거절 답이 옵니다.':'';
  // Sending stays open: a send to a device that cannot be reached is refused before anything leaves this Mac (not-sent).
  if(device.route==='recent-unreachable')return {status:device.platform?'ready':'os-unconfirmed',canAsk:true,badge:ROOM_ROUTE_UNREACHABLE_BADGE,
    note:ROOM_ROUTE_UNREACHABLE_NOTE+projectOnly};
  // An approved Windows PC is not yet one that answers (F5, 2026-12-06): it reads ready only after a send reached it lately.
  // The observer is whichever device opened the window — a Windows PC too (#197) — so it is 「지금 쓰는 이 기기」, never 「이 Mac」.
  if(device.platform==='win32'&&device.route!=='recent-response')return {status:'ready',canAsk:true,badge:'Windows · 연결 확인 전',
    note:'이 Windows PC는 OPS 작업을 받도록 승인돼 있습니다. 다만 지금 쓰는 이 기기가 최근에 그 기기와 대화 연결을 확인하지 못했습니다 — 보내면 연결부터 확인하고, 닿지 않으면 보내지 않았다고 알려 드립니다.'+projectOnly};
  if(!device.platform)return {status:'os-unconfirmed',canAsk:true,badge:'OS 확인 전',
    note:('이 기기의 앱이 아직 OS를 알려 주지 않았습니다(옛 버전일 수 있습니다). 작업은 보낼 수 있고, 받지 못하면 그 이유가 답으로 옵니다.'+projectOnly)};
  return {status:'ready',canAsk:true,badge:null,note:projectOnly.trim()||null};
}

export function agentstozRooms(input:{selfName:string;selfPlatform?:CommunityDevicePlatform|null;devices:readonly RoomDevice[];sent:readonly OpsSentRequest[];fanouts:readonly OpsSentFanout[];
  unread?:number;known?:ReadonlySet<string>|null;now:number}):AgentstozRoom[]{
  const openBy=new Map<string,number>(),lastSentAt=new Map<string,{at:number;name:string}>(),sentBy=new Map<string,OpsSentRequest[]>();
  // The same day the window and the sidecar keep reading a row for (2026-11-08): a week-old unknown row is not 「결과 확인 전」.
  const open=(row:OpsSentRequest|OpsSentFanout)=>!opsSentSettled(row)&&row.createdAt>=input.now-ROOM_POLL_WINDOW_MS;
  for(const row of input.sent){
    if(open(row))openBy.set(row.deviceId,(openBy.get(row.deviceId)??0)+1);
    const list=sentBy.get(row.deviceId);if(list)list.push(row);else sentBy.set(row.deviceId,[row]);
    const seen=lastSentAt.get(row.deviceId);
    if(!seen||row.createdAt>seen.at)lastSentAt.set(row.deviceId,{at:row.createdAt,name:row.displayName});
  }
  const rooms:AgentstozRoom[]=[
    {key:ROOM_ALL,kind:'all',name:'전체방',canAsk:true,canFanout:false,fanoutSkip:null,badge:null,note:null,quiet:null,signal:null,twin:null,
      open:hallOpenFanouts(input.fanouts,input.now).length,unread:Math.max(0,input.unread??0),isNew:false},
    {key:ROOM_SELF,kind:'self',name:input.selfName.trim()?communityDeviceLabel(input.selfName):'이 기기',canAsk:false,canFanout:false,fanoutSkip:null,
      platform:input.selfPlatform??null,badge:input.selfPlatform?`이 기기 · ${platformName(input.selfPlatform)}`:input.selfName.trim()?'이 기기':null,
      note:null,quiet:null,signal:null,twin:null,open:0,unread:0,isNew:false},
  ];
  const present=new Set<string>();let fanoutCount=0;
  for(const device of input.devices){
    // One room per device; the list already folds a device's OPS and project endpoints into one row.
    if(present.has(device.deviceId))continue;present.add(device.deviceId);
    const state=deviceRoomState(device);
    const stale=communityDeviceStale(device.lastSeenAt,input.now);
    const quiet=stale?communityDeviceLastSeen(device.lastSeenAt!,input.now):null;
    // The same order and rules as askCommunityOps: not an OPS, then quiet, then over the cap. A device that cannot
    // take OPS work at all (Windows) reads 「작업은 아직 못 받음」 instead.
    const fanoutSkip=!state.canAsk?null:device.kind!=='ops'?'OPS 비공개':stale?`응답 없음 · ${quiet}`:fanoutCount>=ROOM_FANOUT_MAX_DEVICES?`한 번에 ${ROOM_FANOUT_MAX_DEVICES}대까지`:null;
    const canFanout=state.canAsk&&fanoutSkip===null;if(canFanout)fanoutCount++;
    rooms.push({key:deviceRoomKey(device.deviceId),kind:'device',name:communityDeviceLabel(device.displayName),deviceId:device.deviceId,
      endpointId:device.endpointId,platform:device.platform??null,...state,canFanout,fanoutSkip,quiet,signal:communityDeviceLastSignal(device.lastSeenAt,input.now),twin:null,open:openBy.get(device.deviceId)??0,unread:0,
      isNew:!!input.known&&!input.known.has(device.deviceId),
      // The dot says on or off (2026-11-29: 2호 was on, yet a Windows room always read 꺼짐 and 「준비 중」, as if starting up).
      // Whether it takes work is the badge's job, not the dot's.
      activity:botActivity(sentBy.get(device.deviceId)??[],input.now,!stale)});
  }
  // A device that left keeps its history, newest first; nothing is sent there.
  for(const [deviceId,last] of [...lastSentAt].sort((a,b)=>b[1].at-a[1].at)){
    if(present.has(deviceId))continue;
    rooms.push({key:deviceRoomKey(deviceId),kind:'device',name:communityDeviceLabel(last.name),deviceId,status:'left',canAsk:false,canFanout:false,fanoutSkip:null,badge:'목록에 없음',
      note:'지금 커뮤니티 기기 목록에 없습니다. 이 기기가 보낸 기록만 보여 줍니다. 다시 들어오면 이 방에서 이어서 맡길 수 있습니다.',
      quiet:null,signal:null,twin:null,open:openBy.get(deviceId)??0,unread:0,isNew:false,activity:'off'});
  }
  markRoomTwins(rooms,!!input.selfName.trim());
  return rooms;
}

/** What tells one of several same-named rooms apart: its OS, its last signal (or that it left the list) and the start of its device ID. */
export function roomTell(room:Pick<AgentstozRoom,'platform'|'signal'|'status'|'deviceId'>):string{
  return [platformName(room.platform),room.status==='left'?'목록에 없음':room.signal,room.deviceId?`기기 ${room.deviceId.slice(0,8)}`:null].filter(Boolean).join(' · ');
}
/**
 * Rooms whose names are equal under the comparison key get a warning each; none is hidden, merged or renamed. This device
 * counts only when its community name is known (the placeholder 「이 기기」 is not a name).
 */
function markRoomTwins(rooms:AgentstozRoom[],selfNamed:boolean):void{
  const named=rooms.filter(room=>room.kind==='device'||(room.kind==='self'&&selfNamed));
  const counts=deviceNameKeyCounts(named.map(room=>room.name));
  for(const room of named){
    const key=deviceNameKey(room.name);if(!key||(counts.get(key)??0)<2)continue;
    const twins=named.filter(other=>other!==room&&deviceNameKey(other.name)===key);
    const others=[...new Set(twins.map(other=>`「${other.name}」`))].join(' · ');
    room.twin=room.kind==='self'
      ?`이 기기와 이름이 같은 기기가 목록에 있습니다(${others}). 서로 다른 기기이고, 이름으로 부르면 어느 기기인지 다시 묻습니다.`
      :`이름이 같은 기기가 ${twins.length+1}대 있습니다(${twins.some(other=>other.kind==='self')?'이 기기 포함 · ':''}${others}). 서로 다른 기기입니다 — 이 방은 ${roomTell(room)}.`;
  }
}

/** The device IDs to remember after a listing, so the next listing can mark the ones that joined since. */
export function knownRoomDevices(devices:readonly RoomDevice[],prior:ReadonlySet<string>|null):Set<string>{
  const known=new Set(prior??[]);for(const device of devices)known.add(device.deviceId);
  // Bounded: a long-lived viewer must not grow this forever. The newest listing always fits.
  return new Set([...known].slice(-256));
}
