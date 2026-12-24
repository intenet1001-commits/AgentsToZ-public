/**
 * 전체방 = one place to talk to every bot (docs/plans/agentstoz-bot-rooms-2026-11-28/PLAN.md P2). This module only decides
 * who a post is for; it sends nothing. Browser-safe, deterministic, no AI.
 *
 * - Only mentions at the very start count (`@3호 빌드 상태 알려줘`, `@1호 @3호 …`, `@모두 …`). An `@` later in the text is
 *   part of the question, so quoting an address never changes who receives it.
 * - A mention matches a device's short name or full name exactly (spaces and letter case ignored), or a seat number
 *   (`@3호`) when exactly one device's short name starts with it. Two candidates are never picked silently: the post
 *   stops with the choices.
 * - No mention: to the 선임 (the lease holder, src/communitySeniorLease.ts) as one request with the 선임 header, or into this
 *   Mac's own OPS when it leads. With nobody listed as 선임 the post goes where 「모든 OPS에 묻기」 went — every OPS that can
 *   answer — and says so; with candidates listed but all off it stops and says so. A device that cannot take OPS work
 *   (Windows 2호 for now) is refused by name, never skipped.
 * - 「작업」 goes to exactly one device; several devices get questions only (PLAN §8-2: doing work on many devices at once is
 *   the risky case).
 */
import {agentstozRooms} from './agentstozRooms';
import {deviceNameKey} from './deviceNameKey';
import {communityDevicePlatform} from './communityDevicePlatform';
import {communityDeviceShortName} from './workroomDeviceLabel';

export const ROOM_ROUTE_ALL_WORDS=['모두','전체','다','all','everyone'];
export const ROOM_ROUTE_MAX_MENTIONS=8;

export interface RouterDevice {
  /** The room key (device:<id>); stable across endpoint changes. */
  key:string;
  name:string;
  short:string;
  endpointId:string|null;
  /** Can take OPS work at all (a Mac, or an older app with no OS reported). */
  canAsk:boolean;
  /** Would be asked by a post with no mention (an OPS, recently heard from, under the cap). */
  canFanout:boolean;
  /** Why it cannot take OPS work, for the refusal sentence. */
  badge:string|null;
  /** Its seat number (PLAN 4-3) when it sits in one: `@3호` means the device in seat 3, whatever its own name says. */
  seat?:number;
}
/**
 * The devices as their seats name them: a seated device is called 「3호」 or 「3호-회사」 (its alias), so the name a replaced
 * Mac still carries never decides who `@3호` reaches. Unseated devices keep their names. Seats come from the lease read.
 */
export function withSeats<T extends RouterDevice>(devices:readonly T[],seats:readonly {number:number;alias:string|null;deviceId:string|null}[]|null|undefined):T[]{
  if(!seats?.length)return [...devices];
  return devices.map(d=>{
    const seat=seats.find(s=>s.deviceId!==null&&d.key===`device:${s.deviceId}`);
    if(seat)return {...d,short:seat.alias?`${seat.number}호-${seat.alias}`:`${seat.number}호`,seat:seat.number};
    // A Mac whose name still carries a number another device now sits in is its old self: 「옛 3호-회사」.
    const named=/^(\d{1,2})호/.exec(d.short);
    return named&&seats.some(s=>s.number===Number(named[1])&&s.deviceId!==null)?{...d,short:`옛 ${d.short}`}:d;
  });
}
export type RoomPostMode='ask'|'task';
export type RoomRoute=
  |{ok:true;mode:RoomPostMode;text:string;all:boolean;targets:RouterDevice[];
    /** No mention: the 선임 when one leads, else everyone who can answer. */
    implicit:boolean;
    /**
     * A post that names nobody, sent to the 선임 as one request (PLAN 4-1): `device` — `targets` is that Mac; `self` — this
     * Mac leads, `targets` is empty and the post goes into its own OPS.
     */
    senior?:{kind:'device'|'self';label:string}}
  |{ok:false;reason:'empty'|'no-targets'|'unknown'|'ambiguous'|'not-receiving'|'task-many'|'too-many'|'senior-asleep'|'senior-unreachable';message:string;
    mention?:string;choices?:RouterDevice[]};
/**
 * Who leads 전체방 (src/communitySeniorLease.ts), as the router needs it. `off` (or absent): nobody is listed, and a post that
 * names nobody goes to every OPS that can answer, as before.
 */
export type RoomSenior={state:'off'}|{state:'asleep';label:string|null}|{state:'held';self:boolean;deviceKey:string;label:string};

/** The one device-name comparison every screen uses (src/deviceNameKey.ts): NFKC, no whitespace, lower case. */
const norm=deviceNameKey;
/** The leading `@token`s and the rest. A token ends at whitespace or a comma. */
export function leadingMentions(text:string):{mentions:string[];rest:string}{
  const mentions:string[]=[];let rest=text.replace(/^\s+/,'');
  for(;;){
    const m=/^@([^\s,@]+)[\s,]*/.exec(rest);
    if(!m)break;
    mentions.push(m[1]!);rest=rest.slice(m[0].length);
  }
  return {mentions,rest:rest.trim()};
}
/** Which devices one mention names: exact short or full name first, then a unique seat-number prefix (`3호` → `3호-회사`). */
export function matchMention<T extends Pick<RouterDevice,'name'|'short'|'seat'>>(mention:string,devices:readonly T[]):T[]{
  const want=norm(mention);
  // A seat number names its seat's device, before any device whose own name starts with that number.
  const seatNumber=/^(\d{1,2})호$/.exec(want);
  if(seatNumber){const seated=devices.filter(d=>d.seat===Number(seatNumber[1]));if(seated.length)return seated;}
  const exact=devices.filter(d=>norm(d.short)===want||norm(d.name)===want);
  if(exact.length)return exact;
  return devices.filter(d=>{const s=norm(d.short);return s.startsWith(want)&&/^[-·_(]/.test(s.slice(want.length));});
}
const isAll=(mention:string)=>ROOM_ROUTE_ALL_WORDS.includes(norm(mention));

export function routeRoomPost(input:{text:string;devices:readonly RouterDevice[];mode:RoomPostMode;senior?:RoomSenior}):RoomRoute{
  const {mentions,rest}=leadingMentions(input.text);
  // 「@ 3호」: an @ with nothing attached would otherwise read as a question to everyone.
  if(/^@(\s|$)/.test(rest))return {ok:false,reason:'unknown',mention:'',message:'@ 바로 뒤에 기기 이름을 붙여 주세요(예: @3호).',choices:[...input.devices]};
  if(!rest)return {ok:false,reason:'empty',message:mentions.length?'@ 뒤에 물을 말이나 맡길 일을 적어 주세요.':'물을 말이나 맡길 일을 적어 주세요.'};
  if(mentions.length>ROOM_ROUTE_MAX_MENTIONS)return {ok:false,reason:'too-many',message:`한 번에 ${ROOM_ROUTE_MAX_MENTIONS}대까지 부를 수 있습니다.`};
  const senior=input.senior;
  if(mentions.length===0&&senior&&senior.state!=='off'){
    // The header in front would hide a slash command from the receiver's natural-language check: refuse it here.
    if(/^\s*[!/]/.test(rest))return {ok:false,reason:'empty',message:'선임에게는 자연어로 적어 주세요(/ 나 ! 로 시작하는 명령은 보낼 수 없습니다).'};
    if(senior.state==='asleep')return {ok:false,reason:'senior-asleep',
      message:`선임${senior.label?`(${senior.label})`:''}과 대행 후보 Mac이 모두 꺼져 있어 지금 받을 Mac이 없습니다. @3호처럼 기기를 부르거나 @모두로 물어 주세요.`};
    if(senior.self)return {ok:true,mode:input.mode,text:rest,all:false,targets:[],implicit:true,senior:{kind:'self',label:senior.label}};
    const device=input.devices.find(d=>d.key===senior.deviceKey);
    if(!device||!device.canAsk||!device.endpointId)return {ok:false,reason:'senior-unreachable',
      message:`선임(${senior.label})에게 지금 보낼 수 없습니다. @3호처럼 기기를 부르거나 @모두로 물어 주세요.`};
    return {ok:true,mode:input.mode,text:rest,all:false,targets:[device],implicit:true,senior:{kind:'device',label:senior.label}};
  }
  const all=mentions.some(isAll)||mentions.length===0;
  let targets:RouterDevice[];
  if(all){
    targets=input.devices.filter(d=>d.canFanout&&d.endpointId);
    if(!targets.length)return {ok:false,reason:'no-targets',message:'지금 물을 수 있는 다른 기기가 없습니다.'};
  }else{
    const picked=new Map<string,RouterDevice>();
    for(const mention of mentions){
      const found=matchMention(mention,input.devices);
      if(!found.length)return {ok:false,reason:'unknown',mention,message:`「@${mention}」에 맞는 기기가 없습니다. 목록의 이름으로 불러 주세요.`,choices:[...input.devices]};
      if(found.length>1)return {ok:false,reason:'ambiguous',mention,message:`「@${mention}」에 맞는 기기가 여럿입니다. 하나를 골라 주세요.`,choices:found};
      const device=found[0]!;
      if(!device.canAsk||!device.endpointId)return {ok:false,reason:'not-receiving',mention,
        message:`${device.short}${device.badge?` · ${device.badge}`:''} — 지금은 여기서 묻거나 맡길 수 없습니다. 그 기기 화면에서 직접 확인해 주세요.`};
      picked.set(device.key,device);
    }
    targets=[...picked.values()];
  }
  if(input.mode==='task'&&(all||targets.length!==1))
    return {ok:false,reason:'task-many',message:'작업은 한 기기에만 맡깁니다. 「@3호」처럼 한 기기를 부르거나 「질문」으로 바꿔 주세요.'};
  return {ok:true,mode:input.mode,text:rest,all,targets,implicit:mentions.length===0};
}

/** What the composer says under the draft: who will receive it, or why it cannot go. */
export function routePreview(route:RoomRoute):string{
  if(!route.ok)return route.message;
  if(route.senior){
    const who=`선임(${route.senior.label}${route.senior.kind==='self'?' · 이 Mac':''})`;
    // A question stays read-only on every Mac it reaches; only a task may be split into work for other Macs.
    return route.mode==='ask'?`받는 곳: ${who}이 읽기만 하며 답합니다(필요하면 다른 Mac에 물어봅니다) · @3호처럼 부르면 그 기기에만`
      :`받는 곳: ${who}이 판단해 직접 하거나 다른 Mac에 나눠 맡깁니다 · @3호처럼 부르면 그 기기에만`;
  }
  const names=route.targets.map(t=>t.short).join(', ');
  if(route.mode==='task')return `받는 기기: ${names} · 그 기기 방에 작업으로 남습니다`;
  return route.implicit?`받는 기기: 물을 수 있는 OPS 모두(${names}) · @3호처럼 부르면 그 기기에만 묻습니다`:`받는 기기: ${names}`;
}

/**
 * Autocomplete for the mention being typed at the start of the draft: the devices whose short name starts with what follows
 * the last leading `@`, plus 「모두」. Empty when the cursor is past the mentions.
 */
export function mentionSuggestions(draft:string,devices:readonly RouterDevice[]):{label:string;value:string}[]{
  const m=/^\s*(?:@[^\s,@]+[\s,]+)*@([^\s,@]*)$/.exec(draft);
  if(!m)return [];
  const typed=norm(m[1]!);
  const options=[...devices.filter(d=>d.canAsk&&d.endpointId).map(d=>({label:d.short,value:d.short})),{label:'모두',value:'모두'}];
  return options.filter(o=>norm(o.value).startsWith(typed)).slice(0,ROOM_ROUTE_MAX_MENTIONS+1);
}
/** The draft with the mention being typed replaced by `@value `. */
export function applyMention(draft:string,value:string):string{
  return draft.replace(/@([^\s,@]*)$/,`@${value} `);
}

/** A community control-list row as the sidecar, voice and MCP see it (src/agentDialogueHost.ts controlDevices). */
export interface RouterControlDevice {endpointId:string;displayName:string;deviceId?:string;kind?:'ops'|'project';lastSeenAt?:string|null;platform?:string|null;opsReceiveReady?:true}
/** The control list as router devices, through the same room rules the window uses (Windows 「준비 중」, stale, cap). */
export function routerDevicesFromControlList(listed:readonly RouterControlDevice[],now:number):RouterDevice[]{
  const rooms=agentstozRooms({selfName:'',sent:[],fanouts:[],now,devices:listed.map(d=>({endpointId:d.endpointId,deviceId:d.deviceId??d.endpointId,
    displayName:d.displayName,kind:d.kind??'ops',lastSeenAt:d.lastSeenAt??null,platform:communityDevicePlatform(d.platform),opsReceiveReady:d.opsReceiveReady}))});
  return rooms.filter(r=>r.kind==='device'&&r.status!=='left').map((r):RouterDevice=>({key:r.key,name:r.name,short:communityDeviceShortName(r.name),
    endpointId:r.endpointId??null,canAsk:r.canAsk,canFanout:r.canFanout,badge:r.badge}));
}

export type RoomDeviceResolution=
  |{ok:true;resolution:{kind:'device';label:string;name:string;deviceId:string;endpointId:string|null;canReceive:boolean;badge:string|null;next:string}}
  |{ok:false;code:'TARGET_ALIAS_AMBIGUOUS';message:string;candidates:{label:string;name:string;deviceId:string}[]}
  |null;
/**
 * `resolve_target` for a community device (PLAN P2 4(c)): the same matcher as an @mention. Only asked after OPS and every
 * project missed, so a project named like a device keeps its name. null = no device by that name either.
 */
export function resolveRoomDevice(alias:string,devices:readonly RouterDevice[]):RoomDeviceResolution{
  const mention=alias.trim().replace(/^@/,'');
  if(!mention||isAll(mention))return null;
  const found=matchMention(mention,devices);
  const brief=(d:RouterDevice)=>({label:d.short,name:d.name,deviceId:d.key.slice('device:'.length)});
  if(found.length>1)return {ok:false,code:'TARGET_ALIAS_AMBIGUOUS',message:`「${mention}」에 맞는 기기가 여럿입니다. 하나를 골라 주세요.`,candidates:found.map(brief)};
  const d=found[0];
  if(!d)return null;
  const canReceive=d.canAsk&&!!d.endpointId;
  return {ok:true,resolution:{kind:'device',...brief(d),endpointId:d.endpointId,canReceive,badge:d.badge,
    next:canReceive?'Questions: agentstoz_use_ask_community_ops with endpointIds [endpointId]. Work: agentstoz_use_submit_ops_request with this endpointId, then wait_ops_request.'
      :`This device cannot take OPS requests now${d.badge?` (${d.badge})`:''}; tell the person instead of sending.`}};
}
