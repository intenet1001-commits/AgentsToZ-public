import type {RemoteCommunityDevice,RemoteCommunityMessage} from './remoteCommunity';
import {leadingMentions,matchMention} from './agentstozRoomRouter';
import {communityDeviceLabel,communityDeviceShortName} from './workroomDeviceLabel';

/**
 * The phone's 「아젠투지 대화」 rooms (2026-11-08): the same 「전체방 + 기기별 방」 as the Mac's 「아젠투지 대화」 window.
 *
 * A device room shows what that device said in chat and what was said to it (a line starting with `@<그 기기>`).
 * The device can carry an optional platform when the phone requests it. Older hosts still list rooms and messages.
 */
export const PHONE_ROOM_ALL='all';
const MAX_SEEN_ROOM_NAMES=64;
export type PhoneRoomOwners=ReadonlyMap<string,string|null>;

/** Shared hall messages identify their sender by name. A name seen under two refs cannot identify either device. */
export function observePhoneRoomOwners(prior:PhoneRoomOwners,devices:readonly RemoteCommunityDevice[]):PhoneRoomOwners {
  const opsNames=new Set(devices.filter(device=>device.kind==='ops').map(device=>communityDeviceLabel(device.name)));
  let changed:Map<string,string|null>|undefined;
  for(const device of devices){
    const name=communityDeviceLabel(device.name);
    if(device.kind!=='ops'&&opsNames.has(name))continue;
    const owners=changed??prior,known=owners.get(name);
    if(known===null||known===device.ref||known===undefined&&owners.size>=MAX_SEEN_ROOM_NAMES)continue;
    (changed??=new Map(prior)).set(name,known===undefined?device.ref:null);
  }
  return changed??prior;
}

export function phoneRoomHistoryUncertain(owners:PhoneRoomOwners,name:string):boolean {
  return owners.get(name)===null||!owners.has(name)&&owners.size>=MAX_SEEN_ROOM_NAMES;
}

export interface PhoneCommunityRoom{
  key:string;
  /** The device's community name without the endpoint suffix (` / 아젠투지(OPS)`). */
  name:string;
  /** The entry its 「워크룸 열기」 drives: the OPS endpoint when the device lists one. Null for 전체방 and a device that left. */
  device:RemoteCommunityDevice|null;
  /** Seen earlier on this screen and no longer in the list: the room stays with its messages, without an action. */
  left:boolean;
}

export const phoneDeviceRoomKey=(name:string)=>'device:'+name;

/** 전체방, then one room per device in list order (a device's OPS and project entries are one room), then rooms that left. */
export function phoneCommunityRooms(devices:readonly RemoteCommunityDevice[],seen:readonly string[]=[]):PhoneCommunityRoom[]{
  const rooms:PhoneCommunityRoom[]=[{key:PHONE_ROOM_ALL,name:'전체방',device:null,left:false}];
  const byName=new Map<string,PhoneCommunityRoom>();
  for(const device of devices){
    const name=communityDeviceLabel(device.name),known=byName.get(name);
    if(known){if(device.kind==='ops'&&known.device?.kind!=='ops')known.device=device;continue;}
    const room={key:phoneDeviceRoomKey(name),name,device,left:false};byName.set(name,room);rooms.push(room);
  }
  for(const name of seen)if(!byName.has(name)){byName.set(name,{key:phoneDeviceRoomKey(name),name,device:null,left:true});rooms.push(byName.get(name)!);}
  return rooms;
}

/** Names to keep for 「목록에 없는 기기」: everything listed so far on this screen, newest listing last, bounded. */
export function phoneSeenDevices(prior:readonly string[],devices:readonly RemoteCommunityDevice[]):string[]{
  const next=[...prior];
  for(const device of devices){const name=communityDeviceLabel(device.name);if(!next.includes(name))next.push(name);}
  return next.slice(-MAX_SEEN_ROOM_NAMES);
}

function roomTargets(rooms:readonly PhoneCommunityRoom[],owners?:PhoneRoomOwners){
  return rooms.filter(room=>room.key!==PHONE_ROOM_ALL)
    .map(({key,name,device})=>({key,name,ref:device?.ref??owners?.get(name),short:communityDeviceShortName(name),
      acceptsLegacyHistory:!owners||!phoneRoomHistoryUncertain(owners,name)}));
}

function messageRoomKeys(message:RemoteCommunityMessage,targets:ReturnType<typeof roomTargets>):string[]{
  if(message.senderRef!==undefined){
    // The hall always keeps the original post. A display name or written @mention cannot identify its historical device.
    const sender=message.senderRef&&targets.find(target=>target.ref===message.senderRef);
    return sender?[sender.key]:[];
  }
  const keys:string[]=[];
  if(!message.self){
    const from=communityDeviceLabel(message.from);
    const sender=targets.find(target=>target.name===from);
    if(sender?.acceptsLegacyHistory)keys.push(sender.key);
  }
  for(const mention of leadingMentions(message.text).mentions){
    const matched=matchMention(mention,targets);
    if(matched.length===1&&matched[0]!.acceptsLegacyHistory)keys.push(matched[0]!.key);
  }
  return keys;
}

/** A device room's messages: what that device said, and what this side said to it. 전체방 has them all. */
export function phoneRoomMessages(messages:readonly RemoteCommunityMessage[],room:PhoneCommunityRoom,rooms:readonly PhoneCommunityRoom[],owners?:PhoneRoomOwners):RemoteCommunityMessage[]{
  if(room.key===PHONE_ROOM_ALL)return [...messages];
  const targets=roomTargets(rooms,owners);
  return messages.filter(message=>messageRoomKeys(message,targets).includes(room.key));
}

/** How close to the bottom (CSS px) still counts as reading a room's newest line. */
export const PHONE_ROOM_NEWEST_SLACK=24;
/**
 * Whether a room's message box shows its newest line. Lines run oldest to newest inside a box of its own height, so a
 * box left at its top opened 전체방 on a month-old line (iPhone 17, 2026-11-09). The panel keeps the newest line in view
 * on opening, switching rooms and new lines, unless the person has scrolled up to read.
 */
export function phoneRoomAtNewest(box:{scrollHeight:number;scrollTop:number;clientHeight:number}):boolean{
  return box.scrollHeight-box.scrollTop-box.clientHeight<=PHONE_ROOM_NEWEST_SLACK;
}

/** What floats over the bottom of the phone page: the 「아젠투지 호출」 dock and the tab bar under it. */
export const PHONE_FLOAT_SELECTOR='.az-voice-dock:not(.az-voice-dock--fullscreen), .workspace-navigation';
/** Gap (CSS px) kept between a room's newest line and what floats over it. */
export const PHONE_ROOM_FLOAT_GAP=12;
/**
 * How far (CSS px) to scroll the page so a room's newest line — the bottom of its message box — clears the dock and the
 * tab bar (`floatTop`, the highest of them over the box's columns). Opening a room on iPhone 17 left its newest line
 * under the 「아젠투지 호출」 dock until the person scrolled the page (2026-11-09). Never so far that the box's own top goes
 * above `ceiling`; 0 when the line is already in view.
 */
export function phoneRoomRevealScroll(input:{boxTop:number;boxBottom:number;floatTop:number;ceiling:number}):number{
  const short=input.boxBottom-(input.floatTop-PHONE_ROOM_FLOAT_GAP);
  if(short<=0)return 0;
  return Math.max(0,Math.min(short,input.boxTop-input.ceiling));
}

/**
 * 「방 목록」 (PLAN §11 M2, after Orca mobile's Bots list): one row per room — avatar, name, the last line this screen received
 * for that room and its time. Built only from what the closed DTO already carries (devices and messages), so a device that
 * says nothing shows that plainly instead of a guessed status, and a device that left the list is the one 「닿지 않음」 line.
 */
export interface PhoneRoomSummary{room:PhoneCommunityRoom;last:{text:string;at:string;self:boolean}|null}
export function phoneRoomSummaries(rooms:readonly PhoneCommunityRoom[],messages:readonly RemoteCommunityMessage[],owners?:PhoneRoomOwners):PhoneRoomSummary[]{
  const targets=roomTargets(rooms,owners);
  const lastByRoom=new Map<string,RemoteCommunityMessage>();
  for(const message of messages)for(const key of messageRoomKeys(message,targets))lastByRoom.set(key,message);
  return rooms.map(room=>{
    const last=room.key===PHONE_ROOM_ALL?messages.at(-1):lastByRoom.get(room.key);
    return {room,last:last?{text:last.text.replace(/\s+/g,' ').trim(),at:last.at,self:last.self}:null};
  });
}
/** Two letters for the avatar: the number of 「아젠투지2호」, else the first two characters. */
export function phoneRoomInitials(name:string):string{
  if(name==='전체방')return '전체';
  const number=name.match(/(\d+)\s*호/);
  if(number)return `${number[1]}호`;
  return [...name.replace(/^아젠투지\s*/,'').trim()||name].slice(0,2).join('');
}
const TONES=['accent','info','ok','warn'] as const;
/** The avatar's colour, the same for a name on every phone and every visit. */
export function phoneRoomTone(name:string):typeof TONES[number]{
  let hash=0;for(const char of name)hash=(hash*31+char.codePointAt(0)!)>>>0;
  return TONES[hash%TONES.length]!;
}
