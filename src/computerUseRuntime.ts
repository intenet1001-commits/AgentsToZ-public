import type {PaseoNativeExecutor} from './computerUseEffortPaseoExecutor';
import type {JevEffort} from './external-ai/jevEffort';
import {isDesktopEffortMode,type DesktopEffortMode} from './workroomEffortMode';
import type {BindCodexDesktopTurn} from './computerUseEffortCodexTurn';
import type {ComputerUseCommunityRegistration} from './computerUseCommunityRegistration';
import {COMPUTER_USE_REMOTE_DESKTOP_NOTE,computerUseUnknownPendingGuidance} from './computerUseRecoveryText';
import {CommunityReceiveAuthorization} from './communityReceiveAuthorization';
import {ComputerUseEffort,EFFORT_SWITCH_OFF,type EffortScopeFenceHost,type LiveEffortControl} from './computerUseEffort';
import type {EffortHelperDispatcher} from './computerUseEffortHelper';
import {EFFORT_ACCESS_OFF_TEXT,EFFORT_ATTENTION_PERSON_LINES,EFFORT_CONTROL_UNAVAILABLE_TEXT,EFFORT_RESTART_REQUIRED_TEXT,EFFORT_UNSUPPORTED_TEXT,EffortRefusal,
  effortRefusalCodeOf,effortGrantHolderLabel, type EffortGrantHolder, type EffortAttentionCode,type EffortAttentionSource} from './computerUseEffortAttention';
import type {ComputerUseAccessSwitchStore} from './computerUseAccessSwitch';
import {type ComputerUseEffortConfirmedStore,type ComputerUseEffortOwnPicksStore,type ComputerUseEffortStopsStore,type ComputerUseEffortSwitchStore} from './computerUseEffortSwitch';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync,renameSync,statSync,unlinkSync,writeFileSync} from 'node:fs';
import {ComputerCallerRegistry,computerCallerGeneration,type AuthenticatedComputerCaller} from './computerUseCaller';
import {ComputerApprovalVerifier} from './computerUseApproval';
import {ComputerUseHost} from './computerUseHost';
import {nativeComputerWorker,RevokingComputerUseChannel,type ComputerUseNativeChannel} from './computerUseNative';
import type {ComputerUseRecovery} from './computerUseRecovery';
import {parseLiveHandsRequest} from './liveHandsMcp';
import {LIVE_HANDS_BUNDLE,LIVE_HANDS_LANE,COMPUTER_USE_CONTROL_PROTOCOL,COMPUTER_USE_WORKER_PROTOCOL,controlAdvertisesScreen,parseComputerTarget} from './computerUseProtocol';
import {ComputerUseScopeHost,withProtectedPromptHint,type HandsLaunchReservation} from './computerUseScopeHost';
import {HANDS_STEPS,parseHandsTool} from './liveHandsCommand';
import {LiveHands,type HandsDecision} from './liveHands';
import {HandsAgent,HandsAgentBlocked,HandsAgentInput,type HandsAgentControl,type HandsAgentDeps} from './handsAgent';
import {HANDS_ALLOW_DAYS,HANDS_ALLOW_DEFAULT_DAYS,addHandsAllowEntry,removeHandsAllowEntry,type HandsAllowListStore} from './handsAllowList';
import {callerHostOwns,remoteCallerHost,unknownCallerHost,type ComputerCallerHost,type ComputerCallerHostResolver,type ComputerCallerOrigin} from './computerUseCallerHost';
import {COMPUTER_USE_REMOTE_REFUSALS,COMPUTER_USE_SCOPE_LIMITS,computerUseRemoteRefusal,parseComputerScopeAgentRequest,parseComputerScopeApplication,parseComputerUseApplicationCheck,parseComputerUseScope,protectedScopeBundle,remoteDesktopClientBundle,sameComputerUseScope,type ComputerUseRemoteRefusalCode,type ComputerUseScope} from './computerUseScopeProtocol';
import {noRemoteHumanInput,type RemoteHumanInputReader} from './computerUseRemoteHumanInput';
import {LiveExternalInputBlocked} from './liveExternalInput';
import {MANAGED_ORCA_BUNDLE} from './managedOrcaChatFollowup';


type LiveAppScope=Extract<ComputerUseScope,{kind:'application'}>;
const LEASE_MS=75_000,MAX_CONNECTIONS=64,NATIVE_STATUS_CACHE_MS=10_000,ACCESS_REQUEST_INTERVAL_MS=60_000;
/** Under the standing allowance another connection may take over a grant left this long without a request. */
export const STANDING_IDLE_MS=120_000;
/** A helper waiting for access can take its own asker's idle whole-Mac grant sooner: the asker handed it this change and keeps working. */
export const DELEGATOR_IDLE_MS=10_000;
export const FINISHED_HELPER_IDLE_MS=3_000;
/**
 * The call's Hands (its steps, a spoken press or fill, the KakaoTalk send) keeps the one whole-Mac grant it opened while it
 * works, so Control's bar, the display badge and the outline stay up for as long as the AI holds this Mac: one grant per
 * step came and went in about a second, and the person saw neither the bar nor the outline (2026-12-20). It ends this long
 * after the last step, at once on 「멈춰」 or the call's end, and at once for another connection that asks for access while
 * no step is running. A question waiting for the person's yes keeps it.
 */
export const LIVE_HANDS_HOLD_MS=15_000;
interface LiveHandsHold {owner:string;connection:Connection;caller:AuthenticatedComputerCaller;grantId:string;epoch:number;secret:string;
  users:number;idleSince:number;ending:boolean;timer?:ReturnType<typeof setTimeout>}
const STANDING_GRANTED='상시 허용으로 바로 허용됐습니다. status로 grant와 epoch를 받아 observe부터 시작하세요.';
const STANDING_PENDING='상시 허용이 켜져 있어 Control이 곧 허용합니다. 잠시 뒤 status로 grant를 확인하세요. 같은 요청을 다시 보내지 마세요.';
const STANDING_PAUSED='Control에서 자동 승인을 일시 중단했습니다. 잠시 뒤 상태를 확인하거나 Control 막대의 「다시 맡기기」를 사용하세요.';
/** While 「앱 에포트 자동 조절」 is on (its default): an AI driving another AI app learns the phase tool here,
 *  where it already reads status, not from MCP instructions (cut at ~2,000 characters by Claude Code). Local AIs only:
 *  an AI app is never an input target for another Mac's AI. */
const EFFORT_HINT=' Codex·Claude·Hermes·Antigravity·Orca·Paseo 앱의 대화를 다루면 작업 단계마다 agentstoz_use_desktop_effort boundary를 한 번 보내세요(앱 에포트 자동 조절 켜짐). 자기 앱은 직접 조작하지 않습니다 — 그 앱 bundleId로 보내면 도우미 워크룸이 맡습니다.';
/** The call's Hands while the person has computer use off: nothing is controlled, and only the person can turn it on. */
export const LIVE_HANDS_ACCESS_OFF='컴퓨터 유즈가 꺼져 있어 이 Mac의 앱을 조작하지 않았습니다. 사람이 AgentsToZ의 도구 및 설정 → 화면 공유·원격 접속 → 컴퓨터 유즈에서 켜야 하며, AI는 켤 수 없습니다.';
const ACCESS_OFF='컴퓨터 유즈가 꺼져 있습니다. 사람이 AgentsToZ의 도구 및 설정 → 화면 공유·원격 접속 → 컴퓨터 유즈에서 켜야 합니다. AI는 켜거나 승인할 수 없습니다.';
const ACCESS_PENDING='사람에게 AgentsToZ의 도구 및 설정 → 화면 공유·원격 접속 → 컴퓨터 유즈에서 「승인 검토 열기」를 누르고 Control에서 Touch ID로 승인해 달라고 알리세요. 승인되면 status로 grant와 epoch를 받습니다. 같은 요청을 다시 보내지 마세요.';
const HOST_NAMES:Record<string,string>={'com.intenet.agentstozbycs':'AgentsToZ','com.stablyai.orca':'Orca','com.openai.codex':'Codex','com.openai.chat':'ChatGPT',
  'com.anthropic.claudefordesktop':'Claude','com.apple.terminal':'Terminal','com.googlecode.iterm2':'iTerm','dev.warp.warp-stable':'Warp','com.mitchellh.ghostty':'Ghostty'};
/** The request's name in Control's review: who asks (MCP client name and the apps it runs in, read from its process
 *  ancestry) and the scope the person switched on. Built here, never from an AI body. */
function accessLabel(client:string,host:ComputerCallerHost,scope:ComputerUseScope){
  const where=host.state==='known'&&host.bundleIds.length?host.bundleIds.map(id=>HOST_NAMES[id.toLowerCase()]??id).join('/'):'실행 앱 미확인';
  return [client,where,scope.kind==='desktop'?'전체 Mac':scope.application.bundleId].join(' · ');
}
const NATIVE_STATUS_CODES=new Set(['signed-main-required','signed-main-link-required','signed-helper-required','helper-unavailable','invalid-native-response','native-outcome-unknown','unsupported-platform']);
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const plain=(v:unknown):v is Record<string,any>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const exact=(v:unknown,keys:string[]):v is Record<string,any>=>plain(v)&&Object.keys(v).length===keys.length&&Object.keys(v).every(k=>keys.includes(k));

// ---- Remote computer use: an AI on another community Mac (docs/design/remote-computer-use-2026-11-01/DESIGN.md) ----
/** Remote connections: 4 per sending device and 16 in all, inside the 64 connections (§8.7). */
const REMOTE_PER_DEVICE=4,REMOTE_TOTAL=16;
/** One remote request-access per connection per 10 s: nobody is asked, so no minute is needed (§8.7). */
export const REMOTE_ACCESS_INTERVAL_MS=10_000;
/** Request-access reads the grant twice, this far apart, before it cancels the request (RC-18: now or never). */
const REMOTE_GRANT_READ_GAP_MS=500;
/** The panel's 「끊기」 blocks that connection for 30 min by default; a person may choose 1 min to a day. */
const REMOTE_CONNECTION_BLOCK_MINUTES=30,REMOTE_BLOCK_MAX_MINUTES=1_440;
const REMOTE_BLOCKED_DEVICES_MAX=64,REMOTE_BLOCKED_CONNECTIONS_MAX=256,REMOTE_SETTINGS_FILE_MAX=256*1024;
/**
 * D11 (2026-11-01): another Mac's AI may use the real pointer as a local AI may; the price is said where it starts
 * (RC-17). A pointer action that ends unknown or as human-takeover halts all AI computer use on that Mac (its own AIs
 * too) until a person reviews it there (D5), so background typing and keys come first.
 */
const REMOTE_POINTER_RISK='포인터 동작(오른쪽·두 번 클릭, 스크롤, 끌기, 누를 요소가 없는 클릭)이 결과 불명이나 사람 개입(human-takeover)으로 끝나면 그 Mac의 사람이 검토할 때까지 그 Mac의 AI 컴퓨터 유즈 전체가 멈추니, 배경 type-text·key(Page Down 등)를 먼저 쓰세요.';
const REMOTE_GRANTED=`그 Mac의 상시 허용으로 바로 허용됐습니다. status로 grant와 epoch를 받아 observe {capture:true}부터 시작하세요. ${REMOTE_POINTER_RISK}`;
const REMOTE_READY=`그 Mac의 상시 허용 아래 전체 Mac만 씁니다. grant가 없으면 request-access를 한 번 보내세요. 바로 허용되지 않으면 대기 없이 취소되고 그 Mac의 사람에게 묻지 않습니다. ${REMOTE_POINTER_RISK}`;
const OTHER_IN_USE_STANDING='다른 AI 연결이 작업 중이라 승인 요청을 Control에 보내지 않았습니다. 그 연결이 2분 동안 아무 요청도 하지 않고 사람이 직접 하기 중이 아니면 넘겨받을 수 있습니다. 잠시 뒤 상태를 확인하고 request-access를 한 번 다시 보내세요.';
const OTHER_IN_USE_PERSON='Mac의 사람이 Control 막대에서 직접 하기 중입니다(person-has-control). 승인 요청을 다시 보내지 말고 사람이 다시 넘겨준 뒤 상태를 확인하세요.';
const OTHER_PENDING='다른 승인 요청이 Control에서 대기 중입니다. 그 요청이 끝난 뒤 다시 요청하세요.';
const DEVICE_ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,CONNECTION_TAG=/^[a-f0-9]{32}$/;
/** Everything another Mac's AI can ask: the whole-Mac agent operations. No v1 window, switch, approval, review or setting (RC-3). */
const REMOTE_OPERATIONS=new Set(['scope-status','scope-request-access','scope-observe','scope-capture','scope-click','scope-type-text','scope-key','scope-scroll','scope-drag','scope-focus-app','scope-receipt','scope-request-human']);
/**
 * Who sends a remote call, as the receiving sidecar knows it: `deviceId` is the sending device the community mailbox
 * recorded (never the request body's), `deviceName` its self-chosen name there, `instance` the 32-hex connection tag of
 * its MCP connection. `client`/`host` (its MCP client and host app) are the sender's claims, for the label only.
 */
export interface ComputerUseRemotePeer {deviceId:string;deviceName:string;instance:string;client?:string;host?:string}
function parseRemotePeer(value:unknown):ComputerUseRemotePeer{
  const bad=()=>Error('원격 연결을 확인하지 못했습니다.');
  if(!plain(value)||Object.keys(value).some(k=>!['deviceId','deviceName','instance','client','host'].includes(k)))throw bad();
  const deviceId=typeof value.deviceId==='string'?value.deviceId.toLowerCase():'';
  if(!DEVICE_ID.test(deviceId)||typeof value.instance!=='string'||!CONNECTION_TAG.test(value.instance)||typeof value.deviceName!=='string'||value.deviceName.length>200)throw bad();
  for(const k of ['client','host'] as const)if(k in value&&(typeof value[k]!=='string'||value[k].length>200))throw bad();
  return {deviceId,deviceName:value.deviceName,instance:value.instance,...(typeof value.client==='string'?{client:value.client}:{}),...(typeof value.host==='string'?{host:value.host}:{})};
}
/**
 * Control refuses a label with a control or format character (Swift CharacterSet.controlCharacters is Cc + Cf), and a
 * bidi or zero-width character would make the name the person reads in Control differ from the one it is. Removed, with
 * line separators and lone surrogates; whitespace runs become one space; cut by code points (never half an emoji).
 */
const UNSAFE_LABEL_CHARACTERS=/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu,UNSAFE_LABEL_CHARACTER=/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
function labelPart(value:unknown,max:number){
  if(typeof value!=='string')return '';
  const chars=Array.from(value.replace(UNSAFE_LABEL_CHARACTERS,'').replace(/\s+/g,' ').trim());
  return chars.slice(0,max).join('').trim();
}
/** The community endpoint name of a device's OPS profile is `<device> / 아젠투지(OPS)`: the device is the part a person knows. */
const withoutOpsSuffix=(name:string)=>name.replace(UNSAFE_LABEL_CHARACTERS,'').replace(/\s*\/\s*아젠투지\(OPS\)\s*$/,'');
/** The device name a remote connection shows: at most 24 characters of the sender's own name. */
export const remoteDeviceName=(name:unknown)=>labelPart(typeof name==='string'?withoutOpsSuffix(name):'',24)||'이름 없음';
/**
 * The remote grant's name in Control's bar and menu (「중단: …」) and in this Mac's panel (RC-10, §7.3):
 * `원격 <device ≤24> (<deviceId 4>) / 연결 <code 8> / <client ≤20>·<host ≤16> · 전체 Mac`, at most 100 UTF-16 units.
 * The client and host parts go first when it is too long; the device code and connection code always stay.
 */
export function remoteAccessLabel(peer:{deviceId:string;deviceName:string;client?:string;host?:string},connectionCode:string){
  const make=(name:string,who:string)=>`원격 ${name} (${peer.deviceId.slice(0,4)}) / 연결 ${connectionCode.slice(0,8)}${who?' / '+who:''} · 전체 Mac`;
  const name=Array.from(remoteDeviceName(peer.deviceName)),who=Array.from([labelPart(peer.client,20),labelPart(peer.host,16)].filter(Boolean).join('·'));
  while(make(name.join(''),who.join('')).length>100&&who.length)who.pop();
  while(make(name.join(''),who.join('')).length>100&&name.length>1)name.pop();
  return make(name.join('').trim(),who.join('').replace(/[·\s]+$/,''));
}
/**
 * Control too old for another Mac's AI (§10 control-update-required), from its last read: no v2 scope or a Control process
 * known to be older (`scope-update-required`), or a v2 Control that reports no standing allowance at all (one from before
 * 957aae76 sends no `standing`). Not the same as a person who has not turned the allowance on, nor as a locked Mac.
 */
function controlOutdated(native:Record<string,any>|undefined){return native?.success===true?!('standing'in native):native?.code==='scope-update-required';}
/** What a remote request-access can say about why this Mac cannot approve now (Control's last read). Null: nothing seen. */
function remoteNotReadyDetail(native:Record<string,any>|undefined):string|null{
  if(!native||native.success!==true)return '그 Mac의 Control 상태를 확인하지 못했습니다.';
  if(native.accessibility!==true)return '그 Mac의 Control 손쉬운 사용 권한이 꺼져 있습니다.';
  if(native.screenRecording!==true)return '그 Mac의 Control 화면 기록 권한이 꺼져 있습니다.';
  if(native.secureInput===true)return '그 Mac에서 보안 입력(암호 입력 등)이 진행 중입니다.';
  return null;
}
/** The refusal for a Control read that cannot approve a remote request now, or null: an outdated Control first. */
function remoteNativeRefusal(native:Record<string,any>|undefined){
  if(controlOutdated(native))return computerUseRemoteRefusal('REMOTE_CONTROL_UPDATE_REQUIRED');
  const detail=remoteNotReadyDetail(native);return detail?computerUseRemoteRefusal('REMOTE_PEER_NOT_READY',detail):null;
}

/**
 * The person's remote settings (`APP_DATA/computer-use-remote.json`, §8.6). Changed only by the management route
 * (`scope-remote-set`). Another process of this user can edit the file: that process already runs code here, so the
 * file is not a boundary (§9).
 */
export interface ComputerUseRemoteSettings {
  schemaVersion:1;allowRemote:boolean;blockedDevices:{deviceId:string;name:string;since:number}[];
  blockedConnections:{deviceId:string;instance:string;until:number}[];noticeShown:boolean;changedAt:number;
}
/** `unreadable`: a file that exists but cannot be read or is not this format — nothing is received until the person saves. */
export interface ComputerUseRemoteSettingsStore {read():{settings:ComputerUseRemoteSettings;unreadable:boolean};write(settings:ComputerUseRemoteSettings):void}
/** No file yet: D1 (2026-11-01) — a Mac whose Control has the standing allowance receives other community Macs' AIs. */
export const defaultComputerUseRemoteSettings=():ComputerUseRemoteSettings=>({schemaVersion:1,allowRemote:true,blockedDevices:[],blockedConnections:[],noticeShown:false,changedAt:0});
const closedRemoteSettings=():ComputerUseRemoteSettings=>({...defaultComputerUseRemoteSettings(),allowRemote:false});
export function parseComputerUseRemoteSettings(value:unknown):ComputerUseRemoteSettings|null{
  if(!exact(value,['schemaVersion','allowRemote','blockedDevices','blockedConnections','noticeShown','changedAt'])||value.schemaVersion!==1||typeof value.allowRemote!=='boolean'||typeof value.noticeShown!=='boolean'
    ||!Number.isSafeInteger(value.changedAt)||value.changedAt<0||!Array.isArray(value.blockedDevices)||value.blockedDevices.length>REMOTE_BLOCKED_DEVICES_MAX
    ||!Array.isArray(value.blockedConnections)||value.blockedConnections.length>REMOTE_BLOCKED_CONNECTIONS_MAX)return null;
  const devices:ComputerUseRemoteSettings['blockedDevices']=[],connections:ComputerUseRemoteSettings['blockedConnections']=[];
  for(const d of value.blockedDevices){
    if(!exact(d,['deviceId','name','since'])||typeof d.deviceId!=='string'||!DEVICE_ID.test(d.deviceId)||devices.some(x=>x.deviceId===d.deviceId)||typeof d.name!=='string'||d.name.length>64||UNSAFE_LABEL_CHARACTER.test(d.name)
      ||!Number.isSafeInteger(d.since)||d.since<0)return null;
    devices.push({deviceId:d.deviceId,name:d.name,since:d.since});
  }
  for(const b of value.blockedConnections){
    if(!exact(b,['deviceId','instance','until'])||typeof b.deviceId!=='string'||!DEVICE_ID.test(b.deviceId)||typeof b.instance!=='string'||!CONNECTION_TAG.test(b.instance)||!Number.isSafeInteger(b.until)||b.until<0)return null;
    connections.push({deviceId:b.deviceId,instance:b.instance,until:b.until});
  }
  return {schemaVersion:1,allowRemote:value.allowRemote,blockedDevices:devices,blockedConnections:connections,noticeShown:value.noticeShown,changedAt:value.changedAt};
}
/** The file store: a missing file is the default, anything unreadable receives nothing; written whole (temp → rename, 0600). */
export function computerUseRemoteSettingsFile(path:string):ComputerUseRemoteSettingsStore{
  return {
    read(){
      let text:string;
      try{const info=statSync(path);if(!info.isFile()||info.size>REMOTE_SETTINGS_FILE_MAX)return {settings:closedRemoteSettings(),unreadable:true};text=readFileSync(path,'utf8');}
      catch(error){return (error as NodeJS.ErrnoException)?.code==='ENOENT'?{settings:defaultComputerUseRemoteSettings(),unreadable:false}:{settings:closedRemoteSettings(),unreadable:true};}
      let value:unknown;try{value=JSON.parse(text);}catch{return {settings:closedRemoteSettings(),unreadable:true};}
      const settings=parseComputerUseRemoteSettings(value);return settings?{settings,unreadable:false}:{settings:closedRemoteSettings(),unreadable:true};
    },
    write(settings){
      const temp=`${path}.${process.pid}.${randomUUID()}.tmp`;
      try{writeFileSync(temp,JSON.stringify(settings,null,2)+'\n',{mode:0o600,flag:'wx'});renameSync(temp,path);}
      catch(error){try{unlinkSync(temp);}catch{}throw error;}
    },
  };
}
/** For tests and hosts without an app data folder: the same rules, kept in memory. */
export function computerUseRemoteSettingsMemory(initial:ComputerUseRemoteSettings|null=null):ComputerUseRemoteSettingsStore{
  let saved=initial?structuredClone(initial):null;
  return {read:()=>({settings:structuredClone(saved??defaultComputerUseRemoteSettings()),unreadable:false}),write:settings=>{saved=structuredClone(settings);}};
}

/**
 * What this Mac's panel shows around remote computer use that the runtime does not hold itself (§2, §6 WP7), given by
 * the sidecar: `profileReady` — the shared control-folder link the community mailbox needs (without it nothing of another
 * Mac reaches this Mac, so the panel says it cannot receive); `usage`/`closeDevice` — this Mac's own AIs on other Macs
 * (the sending client's 「사용 중」 and the panel's 「끊기」). Reads names, codes and times only; nothing secret.
 */
export interface ComputerUseRemoteLink {
  profileReady():boolean;
  usage():{sessions:readonly {deviceId:string;deviceName:string;connection:string;client:string|null;since:number;lastCallAt:number;active:boolean}[]};
  closeDevice(deviceId:string):number;
}
/** One open session of this Mac's AI on another Mac, as the management status carries it (normalized, at most 64). */
export interface ComputerUseOutgoingSession {deviceId:string;deviceName:string;connection:string;client:string;since:number;lastCallAt:number;active:boolean}
const OUTGOING_SESSIONS_MAX=64;
function outgoingSessions(link:ComputerUseRemoteLink):ComputerUseOutgoingSession[]{
  let sessions:readonly unknown[];try{const value=link.usage()?.sessions;sessions=Array.isArray(value)?value:[];}catch{return [];}
  const out:ComputerUseOutgoingSession[]=[];
  for(const s of sessions){
    if(!plain(s)||typeof s.deviceId!=='string'||!DEVICE_ID.test(s.deviceId.toLowerCase())||typeof s.connection!=='string'||!/^[a-f0-9]{1,32}$/.test(s.connection)
      ||!Number.isFinite(s.since)||!Number.isFinite(s.lastCallAt))continue;
    out.push({deviceId:s.deviceId.toLowerCase(),deviceName:remoteDeviceName(s.deviceName),connection:s.connection.slice(0,8),client:labelPart(s.client,20),
      since:s.since,lastCallAt:s.lastCallAt,active:s.active===true});
    if(out.length>=OUTGOING_SESSIONS_MAX)break;
  }
  return out;
}
/** `host`: the app this connection's AI runs in, read once from its process ancestry when it registers (never from a body).
 *  `remote`: set for a connection of an AI on another Mac; its host is that Mac's refused set, never read from a process. */
type RemoteIdentity={deviceId:string;deviceName:string;deviceCode:string;instance:string;client:string;host:string};
type LiveHandsConnection={id:string;credential:string;caller:AuthenticatedComputerCaller;approvalId?:string;stopped:boolean};
type Connection={liveHands?:LiveHandsConnection;liveHandsStarting?:boolean;id:string;code:string;label:string;credential:string;until:number;createdAt:number;grants:Map<string,{grant:string;epoch:number;expiresAt:number}>;host:Promise<ComputerCallerHost>;remote?:RemoteIdentity};
type Pending={connection:Connection;caller:AuthenticatedComputerCaller;generation:string;request:ReturnType<ComputerUseHost['requestApproval']>;label:string};
const HANDS_NEEDS_ACCESS='먼저 agentstoz_use_computer_session의 request-access로 이 Mac의 제어 허용을 받으세요.';
const MCP_HANDS='mcp:';
const mcpHandsOwner=(connectionId:string)=>MCP_HANDS+connectionId;
/**
 * A transport identifies an MCP connection, not an app's individual chat. No caller from a body or ancestry hint
 * authorizes input. Only Control's native human approval creates a grant; connections are bounded and short leased.
 */
export class ComputerUseRuntime {
  readonly hands:LiveHands;
  /** Works an app one step at a time, for the call's own AI and for any agent on the local MCP. */
  readonly handsSteps?:HandsAgent;
  private readonly handsAllowList?:HandsAllowListStore;
  private readonly effort:ComputerUseEffort;
  private readonly effortSwitch?:ComputerUseEffortSwitchStore;
  private desktopEffortMode:DesktopEffortMode='auto';
  /** Where the switch's state came from: `default` (no file: on), `saved` (the person's choice), `unreadable` (a bad file:
   *  off until the person turns it on again, which writes a new file), `memory` (no store). */
  private effortSource:'default'|'saved'|'unreadable'|'memory';
  private readonly platform:NodeJS.Platform;
  private registry:ComputerCallerRegistry;
  private host:ComputerUseHost;
  private approvals:ComputerApprovalVerifier;
  private connections=new Map<string,Connection>();
  private readonly liveConnectionSalt=randomUUID();
  private readonly liveHandsHolds=new Map<string,LiveHandsHold>();
  private readonly liveHandsOpening=new Map<string,Promise<unknown>>();
  private pending=new Map<string,Pending>();
  /**
   * The person's switch. While on, an AI connection may ask for exactly this scope and Control still asks the person
   * (Touch ID or password) for each request unless native standing consent covers it.
   * Whole-Mac mode is saved. A selected app is bound to a running process.
   */
  private access:{enabled:false}|{enabled:true;scope:ComputerUseScope}={enabled:false};
  private readonly accessStore?:ComputerUseAccessSwitchStore;
  private accessUnreadable=false;
  private accessDisabledAt:number|undefined;
  /**
   * Control's standing allowance (상시 허용) as last read. The person turns it on in Control with Touch ID; it outlives
   * app and Control restarts. While on and the switch is off, the switch reads as on for the whole Mac and Control
   * approves desktop requests itself. Only Control decides it; this copy only shows it and skips the per-minute limit.
   */
  private standing:{since:number}|null=null;
  private accessAsked=new Map<string,number>();
  private accessRequesting=false;
  private liveHandsRevocation=0;
  private publicKey?:Uint8Array;
  private syncing=false;
  private disposed=false;
  private nativeStatus?:{observedAt:number;value:Record<string,unknown>};
  private readonly startedAvailable:boolean;
  private now:()=>number;
  private readonly channel:ComputerUseNativeChannel;
  private readonly scope:ComputerUseScopeHost;
  private readonly callerHost?:ComputerCallerHostResolver;
  /** Whether this runtime receives AIs of other Macs at all: only the bundled macOS sidecar (RC-12). */
  private readonly acceptRemote:()=>boolean;
  private readonly remoteStore?:ComputerUseRemoteSettingsStore;
  private pendingReceiveChange?:{id:string;version:string|null;unblock?:string;enable:boolean};
  private receiveReviewStarting=false;
  private receiveReviewUnconfirmed?:string;
  /** A failed restrictive commit cannot loosen this runtime. A durable explicit Off is the recovery. */
  private receiveRestrictionWriteFailed=false;
  private readonly receiveAuthorization?:CommunityReceiveAuthorization;
  private remoteState?:{settings:ComputerUseRemoteSettings;unreadable:boolean};
  private readonly remoteLink?:()=>ComputerUseRemoteLink|null;
  private readonly communityRegistration?:()=>Promise<ComputerUseCommunityRegistration>;
  private readonly sleep:(ms:number)=>Promise<void>;
  /**
   * `callerHost` reads a new connection's host app (src/computerUseCallerHost.ts); without it every host is unknown.
   * `acceptRemote` (default off) lets `remote()` admit AIs of other Macs; it needs `remoteSettings`, the person's
   * file. `remoteHumanInput` reads whether a person controls this Mac through AgentsToZ Screen (SR-34) before any AI
   * input, whole-Mac scope and one window alike; the sidecar passes the real reader, and without one nothing is read
   * (as `callerHost`, so a test never depends on this Mac's Screen). `sleep` is the wait between a remote
   * request-access's two grant reads. `remoteLink` (read when the panel asks; may return null while the sidecar has none)
   * gives the panel the shared-folder link and this Mac's own sessions on other Macs; without it neither is shown.
   * `communityRegistration` (src/computerUseCommunityRegistration.ts) fills the 「커뮤니티 기능 등록」 card; it never throws
   * and answers from a short cache, and without it the card keeps pointing to the Viewer.
   * `effortSwitch` (src/computerUseEffortSwitch.ts) keeps the person's 「앱 에포트 자동 조절」 across restarts;
   * without it the switch starts on (its default) and lives in memory. `effortStops` keeps the conversations a person
   * changed by hand stopped across restarts; without it they last until the sidecar exits.
   */
  constructor(channel:ComputerUseNativeChannel,private readonly recovery:ComputerUseRecovery,options:{now?:()=>number;callerHost?:ComputerCallerHostResolver;handsDecision?:HandsDecision;handsApps?:Omit<HandsAgentDeps,'control'>;
    acceptRemote?:boolean|(()=>boolean);remoteSettings?:ComputerUseRemoteSettingsStore;remoteHumanInput?:RemoteHumanInputReader;sleep?:(ms:number)=>Promise<void>;
    remoteLink?:()=>ComputerUseRemoteLink|null;receiveAuthorization?:CommunityReceiveAuthorization;communityRegistration?:()=>Promise<ComputerUseCommunityRegistration>;
    accessSwitch?:ComputerUseAccessSwitchStore;effortSwitch?:ComputerUseEffortSwitchStore;effortStops?:ComputerUseEffortStopsStore;
    /** The person's Hands 「다시 묻지 마」 list (src/handsAllowList.ts), changed only by the management route. */
    handsAllowList?:HandsAllowListStore;
    /** The scope fence's stops, in their own file: they too outlive a restart (review E-4). */
    effortScopeStops?:ComputerUseEffortStopsStore;
    /** This host's own model picks (10 minutes), so an update right after a pick does not read it as a person's. */
    effortOwnPicks?:ComputerUseEffortOwnPicksStore;
    effortConfirmed?:ComputerUseEffortConfirmedStore;
    jevEffort?:JevEffort;
    /** The app in front right now (read-only), for a host turn whose last job was held with the app behind. */
    frontmostBundleId?:()=>Promise<string|null>;
    bindCodexTurn?:BindCodexDesktopTurn;bindClaudeTurn?:BindCodexDesktopTurn;bindOrcaTurn?:BindCodexDesktopTurn;bindPaseoTurn?:BindCodexDesktopTurn;
    /** Paseo: the provider of the one local agent with a title (its daemon, read-only; src/computerUseEffortPaseoTurn.ts). */
    paseoProvider?:(title:string)=>Promise<string|null>;paseoNative?:(authorize:()=>Promise<boolean>)=>PaseoNativeExecutor;platform?:NodeJS.Platform;
    /** The Mac's 「모델 자동」 (src/workroomModelAutoSetting.ts). Omitted: a Live automatic plan never changes the model. */
    modelAuto?:()=>boolean;
    /** 「더 올리기」 (src/workroomEffortRaiseSetting.ts): desktop auto may use xhigh/max and lower them (ComputerUseEffort). */
    effortRaise?:()=>boolean;
    /** The scope fence (src/effortScopeFence.ts) around a desktop picker's inputs. Omitted: nothing is read. */
    effortScopeFence?:EffortScopeFenceHost}={}){
    if((options.acceptRemote===true||typeof options.acceptRemote==='function')&&!options.remoteSettings)throw Error('다른 Mac의 AI를 받으려면 원격 설정 저장소가 필요합니다.');
    this.acceptRemote=typeof options.acceptRemote==='function'?options.acceptRemote:()=>options.acceptRemote===true;this.remoteStore=options.remoteSettings;this.remoteLink=options.remoteLink;
    this.receiveAuthorization=options.receiveAuthorization;this.communityRegistration=options.communityRegistration;
    this.accessStore=options.accessSwitch;
    if(this.accessStore)try{
      const saved=this.accessStore.read();this.accessUnreadable=saved.unreadable;
      if(saved.enabled&&!saved.unreadable)this.access={enabled:true,scope:{kind:'desktop'}};
      if(!saved.enabled)this.accessDisabledAt=saved.changedAt;
    }catch{this.accessUnreadable=true;}
    // On by default (no file, or no store). A file that cannot be read is off and says so; the person turns it on again.
    this.effortSwitch=options.effortSwitch;this.platform=options.platform??process.platform;let effortOn=true;this.effortSource='memory';
    if(options.effortSwitch){try{const read=options.effortSwitch.read();this.desktopEffortMode=read.mode??(read.enabled?'auto':'off');effortOn=read.enabled===true&&!read.unreadable;this.effortSource=read.unreadable?'unreadable':read.missing?'default':'saved';}catch{effortOn=false;this.effortSource='unreadable';}}
    this.desktopEffortMode=effortOn?'auto':this.desktopEffortMode==='auto'?'off':this.desktopEffortMode;
    this.effort=new ComputerUseEffort(()=>this.now(),effortOn,options.effortStops,options.bindCodexTurn,options.bindClaudeTurn,options.bindOrcaTurn,options.modelAuto,options.bindPaseoTurn,options.effortRaise);
    const jevEffort=options.jevEffort;
    if(jevEffort){
      const guardedJevEffort:JevEffort=(text,active,onWait)=>
        jevEffort(text,()=>this.effortBlock()===null&&(active?.()??true),onWait);
      guardedJevEffort.activeEpoch=jevEffort.activeEpoch?.bind(jevEffort);
      this.effort.setJevEffort(guardedJevEffort);
    }
    if(options.paseoProvider)this.effort.setPaseoProvider(options.paseoProvider);
    if(options.paseoNative)this.effort.setPaseoNative(options.paseoNative(async()=>{
      try{this.standing=await this.scope.standing();}catch{return false;}
      return this.canWritePaseoEffort();
    }),()=>this.canWritePaseoEffort());
    if(options.effortScopeFence)this.effort.setScopeFence(options.effortScopeFence);
    if(options.effortScopeStops)this.effort.setScopeStopsStore(options.effortScopeStops);
    this.sleep=options.sleep??(ms=>new Promise(resolve=>setTimeout(resolve,ms)));
    this.hands=new LiveHands(options.handsDecision);
    // A yes is the person's own only in the call, where the host judged their words; an agent's `confirm` is the agent's word.
    this.handsAllowList=options.handsAllowList;
    if(options.handsApps)this.handsSteps=new HandsAgent({...options.handsApps,control:(owner,bundleId,active)=>this.handsStepControl(owner,bundleId,active),ready:(owner,tool)=>this.handsStepReady(owner,tool),
      ...(options.handsAllowList?{allowList:options.handsAllowList}:{}),personAnswers:owner=>!owner.startsWith(MCP_HANDS)});
    this.callerHost=options.callerHost;
    this.frontmostBundleId=options.frontmostBundleId??(async()=>null);
    this.startedAvailable=channel.available;this.channel=new RevokingComputerUseChannel(channel,undefined,body=>{
      const caller=body.caller;
      if(!plain(caller))return;
      if(caller.lane===LIVE_HANDS_LANE&&!['revoke','receipt'].includes(String(body.operation))){
        const connection=[...this.connections.values()].find(c=>c.id===caller.sessionId);
        const session=connection?.liveHands;
        if(!connection||connection.until<=this.now()||!session||session.stopped
          ||computerCallerGeneration(session.caller)!==caller.generation)
          throw Object.assign(Error('라이브 핸즈 승인이 끝났습니다.'),{notDispatched:true});
      }
      if(caller.lane!=='remote'||['scope-receipt','scope-revoke'].includes(String(body.operation)))return;
      const connection=[...this.connections.values()].find(c=>c.id===caller.sessionId);
      const refused=connection?.remote?this.remoteRefusalFor(connection.remote):'REMOTE_DEVICE_BLOCKED';
      if(refused)throw Object.assign(computerUseRemoteRefusal(refused),{notDispatched:true});
    });
    // A connection ends by its 75 s lease (heartbeats renew it) or disconnect, not a day later: the credential lasts as
    // long as a switched-on v2 grant may (COMPUTER_USE_SCOPE_LIMITS.grantMs), so a long session is not cut silently.
    this.now=options.now??Date.now;this.registry=new ComputerCallerRegistry({now:this.now,limit:MAX_CONNECTIONS,lifetimeMs:COMPUTER_USE_SCOPE_LIMITS.grantMs});
    // After the clock: the own picks are read against it (v4415 threw here when this ran earlier in the constructor).
    if(options.effortOwnPicks)this.effort.setOwnPicksStore(options.effortOwnPicks);
    if(options.effortConfirmed)this.effort.setConfirmedStore(options.effortConfirmed);
    const approvals=this.approvals=new ComputerApprovalVerifier({now:this.now,helperPublicKey:()=>{
      if(!this.publicKey)throw Error('서명된 도우미 승인 키가 없습니다.');return this.publicKey;
    }});
    const remoteHumanInput=options.remoteHumanInput??noRemoteHumanInput;
    this.host=new ComputerUseHost({now:this.now,recovery,approvals,remoteHumanInput,createWorker:async context=>nativeComputerWorker(this.channel,context)});
    this.scope=new ComputerUseScopeHost(this.channel,recovery,this.now,
      async sessionId=>[...this.connections.values()].find(c=>c.id===sessionId)?.host??unknownCallerHost('connection-ended'),
      COMPUTER_USE_SCOPE_LIMITS,remoteHumanInput);
  }
  private touch(instance:unknown,label:unknown,create=true,origin:ComputerCallerOrigin|null=null):Connection{
    if(this.disposed||typeof instance!=='string'||!/^[a-f0-9]{64}$/.test(instance))throw Error('AI 연결을 확인하지 못했습니다.');
    this.reap();const key=hash(instance);let connection=this.connections.get(key);
    if(!connection){
      if(!create||this.connections.size>=MAX_CONNECTIONS)throw Error('AI 연결을 다시 열어 주세요.');
      const id='mcp_'+randomUUID();
      const name=typeof label==='string'?label.replace(/[^A-Za-z0-9 ._()+-]/g,'').trim().slice(0,40):'';
      // Read from the socket that registers the connection, so a later request cannot name a different host.
      const host=this.callerHost?this.callerHost(origin).catch(()=>unknownCallerHost('resolver-failed')):Promise.resolve(unknownCallerHost('resolver-missing'));
      connection={id,code:id.slice(4),label:name||'MCP',credential:this.registry.issue({sessionId:id,lane:'connection'}),until:this.now()+LEASE_MS,createdAt:this.now(),grants:new Map(),host};
      this.connections.set(key,connection);
    }
    connection.until=this.now()+LEASE_MS;return connection;
  }
  private caller(connection:Connection){
    const caller=this.registry.authenticate(connection.credential);if(!caller)throw Error('AI 연결이 끝났습니다.');return caller;
  }
  /** The switch as the person sees it: theirs, or the whole Mac while the standing allowance is on. */
  private effectiveAccess():{enabled:false}|{enabled:true;scope:ComputerUseScope}{
    if(this.accessUnreadable)return {enabled:false};
    if(this.access.enabled)return this.access;
    return this.standing&&this.standing.since>(this.accessDisabledAt??-1)?{enabled:true,scope:{kind:'desktop'}}:{enabled:false};
  }
  private sameAccess(a:{enabled:boolean;scope?:ComputerUseScope},b:{enabled:boolean;scope?:ComputerUseScope}){return a.enabled===b.enabled&&(!a.enabled||!!a.scope&&!!b.scope&&sameComputerUseScope(a.scope,b.scope));}
  private publicAccess(){const access=this.effectiveAccess(),standing=this.standing?{standing:{since:this.standing.since}}:{};
    return access.enabled?{enabled:true,scope:structuredClone(access.scope),...standing}:{enabled:false,...standing,...(this.accessUnreadable?{unreadable:true}:{})};}
  private saveAccess(enabled:boolean){
    try{
      this.accessStore?.write(enabled);
      this.accessDisabledAt=enabled?undefined:this.now();
      this.accessUnreadable=false;
    }
    catch{this.turnAccessOff();this.accessUnreadable=true;throw Error('컴퓨터 유즈 설정을 저장하지 못했습니다. 앱 설정에서 저장 상태를 확인하세요.');}
  }
  private applicationTargetBlock(host: ComputerCallerHost,bundleId:string) {
    if (protectedScopeBundle(bundleId) || remoteDesktopClientBundle(bundleId)) return 'protected-app';
    if (host.state !== 'known') return 'host-unknown';
    if (callerHostOwns(host, bundleId)) return 'own-host';
    return null;
  }
  private applicationAccessBlock(host: ComputerCallerHost, bundleId: string, access: ReturnType<ComputerUseRuntime['effectiveAccess']>) {
    const blocked=this.applicationTargetBlock(host,bundleId);
    if(blocked)return blocked;
    if (!access.enabled) return 'access-off';
    if (access.scope.kind !== 'application' || access.scope.application.bundleId.toLowerCase() !== bundleId) return 'different-scope';
    return null;
  }
  private applicationStatus(caller: AuthenticatedComputerCaller, host: ComputerCallerHost, bundleId: string, result: Awaited<ReturnType<ComputerUseScopeHost['agentStatus']>>,
                            access=this.effectiveAccess(),liveOwner?:string) {
    const blocked = this.applicationAccessBlock(host, bundleId, access);
    if (blocked) return blocked;
    if (!this.channel.available || result.native.success !== true) return 'control-unavailable';
    if (result.native.accessibility !== true || result.native.screenRecording !== true) return 'permissions-missing';
    if (result.native.secureInput === true) return 'secure-input';
    const grant = access.enabled ? result.grants.find(g => sameComputerUseScope(g.scope, access.scope)) : undefined;
    if (grant) {
      if (grant.halted) return 'review-required';
      if (grant.owner === 'person') return 'person-has-control';
      return grant.busy ? 'busy' : 'approved';
    }
    if (!access.enabled) return 'approval-required';
    const ownership=this.scope.applicationBlock(access.scope,caller.sessionId,liveOwner);
    if(ownership)return ownership;
    if (!result.pending.length) return 'approval-required';
    return this.scope.hasPendingScope(caller, access.scope) ? 'approval-pending' : 'other-approval-pending';
  }
  /** Off ends every grant and waiting request of every connection (both modes); the connections themselves stay. */
  private turnAccessOff(){
    this.access={enabled:false};this.accessAsked.clear();this.liveHandsRevocation++;
    // Retire only sessions that hold something: the channel has a bounded retirement queue (up to 64 connections).
    const v1=new Set([...this.host.list().map(g=>g.caller.sessionId),...[...this.pending.values()].map(p=>p.connection.id)]);
    for(const c of this.connections.values()){
      this.effort.end(c.id);
      this.scope.endSession(c.id);
      if(c.liveHands)c.liveHands.stopped=true;
      if(v1.has(c.id)){this.host.endSession(c.id);this.channel.retire!({operation:'revoke-session',sessionId:c.id});}
    }
    for(const[id]of this.pending){this.pending.delete(id);this.approvals.cancel(id);}
  }
  /**
   * An AI asks for the scope the person switched on, optionally requiring a match to a specific app. The label comes
   * from this connection's registered name and process ancestry. One waiting request at a time, one per connection per minute.
   */
  private async requestAccess(c:Connection, applicationBundleId?:string,live?:{scope:LiveAppScope;configured:()=>boolean;ownerKey:string}):Promise<Record<string,any>>{
    // One request travels at a time, so a second ask cannot pass the checks below before the first is recorded.
    if(this.accessRequesting)throw Error('승인 요청을 Control에 보내는 중입니다. 잠시 뒤 status로 확인하고 같은 요청을 다시 보내지 마세요.');
    this.accessRequesting=true;
    try{
      this.standing=await this.scope.standing();
      const currentAccess=()=>{
        if(!live)return this.effectiveAccess();
        return live.configured()?{enabled:true as const,scope:live.scope}:{enabled:false as const};
      };
      const host=await c.host,access=currentAccess();
      if(applicationBundleId!==undefined){
        const blocked=this.applicationAccessBlock(host,applicationBundleId,access);
        if(blocked)return {success:true,state:'not-requested',applicationTarget:{bundleId:applicationBundleId,state:blocked}};
      }
      if(!access.enabled)throw Error(ACCESS_OFF);
      const ownership=this.scope.applicationBlock(access.scope,c.id,live?.ownerKey);
      if(ownership&&applicationBundleId!==undefined&&!live){
        return {success:true,state:'not-requested',applicationTarget:{bundleId:applicationBundleId,state:ownership}};
      }
      this.scope.assertApplicationAvailable(access.scope,c.id,live?.ownerKey);
      const standing=this.scope.standingCovers(access.scope.kind);
      if(standing&&this.scope.standingPaused())throw Error(STANDING_PAUSED);
      let scoped=await this.scope.managementStatus();
      const assertCurrentScope=()=>{
        if(!this.sameAccess(currentAccess(),access))throw Error('컴퓨터 유즈 범위가 바뀌었습니다. 현재 범위를 확인하세요.');
      };
      assertCurrentScope();
      if(scoped.grants.some(g=>!g.halted&&g.caller.sessionId===c.id&&sameComputerUseScope(g.scope,access.scope)))return {success:true,state:'granted',guidance:'이미 허용됐습니다. status로 grant와 epoch를 받으세요.'};
      const mine=scoped.pending.find(p=>p.connectionId===c.id);
      if(mine){
        if(applicationBundleId!==undefined&&!sameComputerUseScope(mine.scope,access.scope)){
          return {success:true,state:'not-requested',applicationTarget:{bundleId:applicationBundleId,state:'other-approval-pending'}};
        }
        return {success:true,state:'pending',expiresAt:mine.expiresAt,guidance:standing?STANDING_PENDING:ACCESS_PENDING};
      }
      if(this.yieldLiveHandsHolds(c.id))scoped=await this.scope.managementStatus();
      if(standing){const asker=this.effort.delegatorAwaitingAccess(c.id);if(asker&&!this.effort.hasUnsettledInput(asker)&&this.scope.yieldIdleOf(asker,DELEGATOR_IDLE_MS))scoped=await this.scope.managementStatus();}
      if(standing){
        const yielded=this.yieldFinishedEffortHelpers(c.id);
        if(this.yieldStandingGrant(c.id)||yielded)scoped=await this.scope.managementStatus();
      }
      if(scoped.grants.some(g=>!g.halted&&g.owner==='person'))throw Error(OTHER_IN_USE_PERSON);
      if(scoped.grants.some(g=>!g.halted&&g.scope.kind==='application'))throw Error('다른 연결이 앱을 제어 중입니다. 사용자가 아젠투지 유즈에서 점유를 종료할 수 있습니다.');
      if(scoped.grants.some(g=>!g.halted)||this.host.list().some(g=>!g.halted)){
        if(!standing)throw Error('다른 AI 연결이 컴퓨터 유즈를 사용 중입니다. 사람이 그 허용을 끝낸 뒤 다시 요청하세요.');
        const current=this.scope.grantHolders().find(holder=>holder.sessionId!==c.id);
        if(!current)throw Error(OTHER_IN_USE_STANDING);
        const holder:EffortGrantHolder={kind:this.effort.isEffortHelper(current.sessionId)?'effort-helper':'other-ai',
          idleSeconds:Math.floor(Math.max(0,this.now()-current.usedAt)/1000)};
        this.effort.noteAttention({code:'standing-grant-in-use',source:'boundary',holder});
        const threshold=this.effort.delegatorAwaitingAccess(c.id)===current.sessionId?DELEGATOR_IDLE_MS
          :this.effort.idleHelpers().includes(current.sessionId)?FINISHED_HELPER_IDLE_MS:STANDING_IDLE_MS;
        const remaining=Math.max(0,Math.ceil(threshold/1000)-holder.idleSeconds);
        throw Error(`다른 AI 연결이 작업 중이라 승인 요청을 Control에 보내지 않았습니다. 현재 ${effortGrantHolderLabel(holder)}. ${remaining? `최대 ${remaining}초 뒤 상태를 확인하세요.`:'현재 연결이 조작을 끝낸 뒤 상태를 확인하세요.'}`);
      }
      if(scoped.pending.length||this.pending.size)throw Error('다른 승인 요청이 Control에서 대기 중입니다. 그 요청이 끝난 뒤 다시 요청하세요.');
      // The limit keeps the person from being asked again and again; under the standing allowance nobody is asked.
      const last=this.accessAsked.get(c.id);
      if(!standing&&last!==undefined&&this.now()-last<ACCESS_REQUEST_INTERVAL_MS)throw Error('방금 보낸 승인 요청이 승인되지 않았습니다. 사람이 원한다고 할 때까지 다시 요청하지 마세요.');
      const label=('연결 '+c.code.slice(0,8)+' / '+accessLabel(c.label,host,access.scope)).slice(0,100);
      assertCurrentScope();
      // The interval starts once the request may have reached Control, including an unknown delivery, so neither is
      // followed by a fresh request inside it. A refusal before it left (a recovery row, an unread or own host, missing
      // permissions, a request that was not sent) starts nothing: the person never saw it to decline.
      const result=await this.scope.requestApproval(this.caller(c),c.id,access.scope,label,()=>{this.accessAsked.set(c.id,this.now());},assertCurrentScope,live?.ownerKey);
      // Switched off or changed while the request travelled: end it again so nothing outlives the switch.
      if(!this.sameAccess(currentAccess(),access)){this.scope.endSession(c.id);throw Error(ACCESS_OFF);}
      if(standing){
        // Control approved it as it arrived (or will on the next read, once an ended grant is gone there): open it now.
        const now=await this.scope.managementStatus();
        if(now.grants.some(g=>!g.halted&&g.caller.sessionId===c.id&&sameComputerUseScope(g.scope,access.scope)))return {success:true,state:'granted',guidance:STANDING_GRANTED};
        return {...result,guidance:STANDING_PENDING};
      }
      return {...result,guidance:ACCESS_PENDING};
    }finally{this.accessRequesting=false;}
  }
  // ---- Remote ----
  private remoteSettings(){
    if(!this.remoteState){
      let state:{settings:ComputerUseRemoteSettings;unreadable:boolean};
      try{state=this.remoteStore?this.remoteStore.read():{settings:closedRemoteSettings(),unreadable:false};}catch{state={settings:closedRemoteSettings(),unreadable:true};}
      this.remoteState=state;
    }
    const now=this.now(),s=this.remoteState.settings;s.blockedConnections=s.blockedConnections.filter(b=>b.until>now);
    return this.remoteState;
  }
  /** Existing legacy Off is a first-install hint. Only an Off written by this runtime fences a live Native policy. */
  private receiveOverlay(row:ReturnType<ComputerUseRecovery['receiveRestrictions']>){
    if(!row){
      const legacy=this.remoteSettings();
      return {settings:{...legacy.settings,allowRemote:!legacy.unreadable},unreadable:legacy.unreadable,version:null};
    }
    let settings:ComputerUseRemoteSettings|null=null;
    try{if(row.settings.length<=REMOTE_SETTINGS_FILE_MAX)settings=parseComputerUseRemoteSettings(JSON.parse(row.settings));}catch{}
    return {settings:settings??closedRemoteSettings(),unreadable:settings===null,version:row.version};
  }
  private receiveSettings(){
    if(!this.receiveAuthorization)return {...this.remoteSettings(),version:null};
    if(this.receiveRestrictionWriteFailed)return {settings:closedRemoteSettings(),unreadable:true,version:null};
    try{return this.receiveOverlay(this.recovery.receiveRestrictions());}
    catch{return {settings:closedRemoteSettings(),unreadable:true,version:null};}
  }
  /** Why a remote peer is not received right now (RC-2 ②③, RC-12), or null. Read on every remote call and heartbeat. */
  private remoteRefusalFor(peer:{deviceId:string;instance:string}):ComputerUseRemoteRefusalCode|null{
    if(this.disposed)return 'REMOTE_UNSUPPORTED';
    try{if(!this.acceptRemote())return 'REMOTE_UNSUPPORTED';}catch{return 'REMOTE_UNSUPPORTED';}
    const local=this.receiveSettings(),native=this.receiveAuthorization?.current();
    if(local.unreadable||!local.settings.allowRemote)return 'REMOTE_BLOCKED_BY_PERSON';
    if(this.receiveAuthorization&&(!native||!native.authorized))return 'REMOTE_UNSUPPORTED';
    if(native&&!native.policy.allowRemote)return 'REMOTE_BLOCKED_BY_PERSON';
    if(native?.policy.blockedDevices.includes(peer.deviceId)||local.settings.blockedDevices.some(d=>d.deviceId===peer.deviceId)
      ||[...(native?.policy.blockedConnections??[]),...local.settings.blockedConnections]
        .some(b=>b.deviceId===peer.deviceId&&b.instance===peer.instance&&b.until>this.now()))return 'REMOTE_DEVICE_BLOCKED';
    return null;
  }
  /** For the receiving host's hello: the same admission as every call, without creating a connection (§7.2). */
  async remoteAdmission(peer:{deviceId:string;instance:string}):Promise<ComputerUseRemoteRefusalCode|null>{
    if(this.receiveAuthorization)await this.refreshReception();
    const deviceId=typeof peer?.deviceId==='string'?peer.deviceId.toLowerCase():'';
    if(!DEVICE_ID.test(deviceId)||typeof peer?.instance!=='string'||!CONNECTION_TAG.test(peer.instance))throw Error('원격 연결을 확인하지 못했습니다.');
    return this.remoteRefusalFor({deviceId,instance:peer.instance});
  }
  private async refreshReception(){
    const legacy=this.remoteSettings(),local=this.receiveSettings();
    try{
      const native=await this.receiveAuthorization?.refresh(legacy.unreadable||!legacy.settings.allowRemote||local.unreadable
        ||!local.settings.allowRemote||local.settings.blockedDevices.length>0||local.settings.blockedConnections.some(b=>b.until>this.now()));
      const review=this.receiveAuthorization?.reviewState(),pending=this.pendingReceiveChange;
      if(!pending||review?.id!==pending.id||review.state==='pending')return;
      if(review.state!=='approved'){this.pendingReceiveChange=undefined;return;}
      if(!native?.authorized||native.rebindable)return;
      this.pendingReceiveChange=undefined;
      this.receiveReviewUnconfirmed=pending.id;
      const base=this.receiveAuthorization?.reviewBase(pending.id);
      if(!base||native.policy.revision!==base.revision+1||native.communityId!==base.communityId||native.profileId!==base.profileId
        ||native.deviceId!==base.deviceId||native.issuerRevision!==base.issuerRevision
        ||pending.enable&&!native.policy.allowRemote
        ||pending.unblock&&(native.policy.blockedDevices.includes(pending.unblock)
          ||native.policy.blockedConnections.some(b=>b.deviceId===pending.unblock&&b.until>this.now())))return;
      const applied=this.recovery.changeReceiveRestrictions(row=>{
        const current=this.receiveOverlay(row);
        if(current.unreadable||current.version!==pending.version)return null;
        const next=structuredClone(current.settings);
        if(pending.enable)next.allowRemote=true;
        if(pending.unblock)this.clearRemoteDeviceBlocks(next,pending.unblock);
        return JSON.stringify(next);
      });
      if(applied)this.receiveReviewUnconfirmed=undefined;
    }
    catch{this.endRemote(()=>true);throw Error('현재 Native 공통 등록·수신 권한을 확인하지 못했습니다.');}
  }
  /** Ends remote connections (their grants and Control requests with them) that `match`; local AIs are not touched. */
  private endRemote(match:(remote:RemoteIdentity)=>boolean){
    for(const[key,c]of this.connections)if(c.remote&&match(c.remote)){this.connections.delete(key);this.end(c);}
  }
  private touchRemote(key:string,peer:ComputerUseRemotePeer):Connection{
    this.reap();let c=this.connections.get(key);
    if(!c){
      const remotes=[...this.connections.values()].filter(x=>x.remote);
      if(this.connections.size>=MAX_CONNECTIONS||remotes.length>=REMOTE_TOTAL||remotes.filter(x=>x.remote!.deviceId===peer.deviceId).length>=REMOTE_PER_DEVICE)throw computerUseRemoteRefusal('REMOTE_RATE_LIMITED');
      const nonce=randomUUID(),id=`rcu_${peer.deviceId}_${peer.instance}_${nonce}`,deviceName=remoteDeviceName(peer.deviceName);
      const remote:RemoteIdentity={deviceId:peer.deviceId,deviceName,deviceCode:peer.deviceId.slice(0,4),instance:peer.instance,client:labelPart(peer.client,20),host:labelPart(peer.host,16)};
      // Its host is not read from a process: what it may not type into is this Mac's refused set for remote AIs (D2).
      c={id,code:nonce,label:`원격 ${deviceName} (${remote.deviceCode})`,credential:this.registry.issue({sessionId:id,lane:'remote'}),until:this.now()+LEASE_MS,createdAt:this.now(),grants:new Map(),
        host:Promise.resolve(remoteCallerHost(peer.deviceId,deviceName)),remote};
      this.connections.set(key,c);
    }
    c.until=this.now()+LEASE_MS;return c;
  }
  /**
   * Scoped unknowns the next observe will settle (2026-11-18: no review wait — the grant is the person's consent). Named
   * in the status so the AI looks at that result before doing it again. A ledger that cannot be read names nothing.
   */
  private unknownPendingGuidance(){if(!this.effectiveAccess().enabled)return '';
    let rows:{scopeKind:string;bundleId:string|null;operation:string}[]=[];try{rows=this.recovery.pendingScope();}catch{}return rows.length?`${computerUseUnknownPendingGuidance(rows)} `:'';}
  /**
   * A remote AI's request-access (§7.3): the whole Mac under this Mac's standing allowance only, and nobody is asked
   * (D4). Control signs it as it arrives or on the next status read; when it has not after two reads (about a second),
   * the request is ended here and in Control (scope-revoke-session) — no request of another Mac ever waits in Control to
   * be approved the moment it unlocks, and none keeps this Mac's own AI from asking (RC-18).
   */
  private async requestRemoteAccess(c:Connection):Promise<Record<string,any>>{
    if(this.accessRequesting)throw Error('승인 요청을 Control에 보내는 중입니다. 잠시 뒤 status로 확인하고 같은 요청을 다시 보내지 마세요.');
    this.accessRequesting=true;
    try{
      const mine=(s:{grants:{halted:boolean;caller:{sessionId:string};scope:ComputerUseScope}[]})=>s.grants.some(g=>!g.halted&&g.caller.sessionId===c.id&&g.scope.kind==='desktop');
      // Re-checked after every wait: the person may have blocked it or switched on an application scope meanwhile.
      const ended=()=>!this.remoteKeyOf(c)||!this.registry.authenticate(c.credential);
      const admitted=()=>{
        const code=this.remoteRefusalFor(c.remote!)??(this.access.enabled&&this.access.scope.kind==='application'?'REMOTE_APP_SCOPE_ACTIVE':null);
        if(code){this.drop(c);throw computerUseRemoteRefusal(code);}
        if(ended()){this.scope.endSession(c.id);throw Error('원격 AI 연결이 끝났습니다. status부터 다시 하세요.');}
      };
      let scoped=await this.scope.managementStatus();admitted();
      if(mine(scoped))return {success:true,state:'granted',guidance:REMOTE_GRANTED};
      const last=this.accessAsked.get(c.id);
      if(last!==undefined&&this.now()-last<REMOTE_ACCESS_INTERVAL_MS)throw computerUseRemoteRefusal('REMOTE_RATE_LIMITED');
      this.accessAsked.set(c.id,this.now());
      if(!this.channel.available)throw computerUseRemoteRefusal('REMOTE_UNSUPPORTED');
      this.standing=await this.scope.standing();admitted();
      if(!this.standing){
        // Control did not answer, is too old, or its allowance is off: say which, so the other Mac can tell them apart.
        const native=(await this.scope.managementStatus()).native as Record<string,any>;
        throw remoteNativeRefusal(native)??computerUseRemoteRefusal('REMOTE_NEEDS_STANDING');
      }
      // Never one of its own (each ends at once below), but nothing of this connection may wait in Control.
      if(scoped.pending.some(p=>p.connectionId===c.id))this.scope.endSession(c.id);
      // Everything that can refuse comes before the idle hand-over, so a request that cannot succeed (Control not ready,
      // another request waiting, a one-window grant in use) never ends this Mac's own AI's idle grant.
      scoped=await this.scope.managementStatus();admitted();
      const blocked=remoteNativeRefusal(scoped.native as Record<string,any>);if(blocked)throw blocked;
      if(this.scope.standingPaused())throw computerUseRemoteRefusal('REMOTE_NEEDS_STANDING');
      if(scoped.pending.length||this.pending.size)throw Error(OTHER_PENDING);
      if(this.host.list().some(g=>!g.halted))throw Error(OTHER_IN_USE_STANDING);
      this.scope.assertApplicationAvailable({kind:'desktop'},c.id);
      this.yieldStandingGrant(c.id);
      const holders=this.scope.grantHolders();
      if(holders.length)throw Error(holders.some(g=>g.person)?OTHER_IN_USE_PERSON:OTHER_IN_USE_STANDING);
      // From here a request may reach Control. Whatever fails — the request itself, or a grant read (sync can throw on an
      // answer it cannot verify) — ends it here and in Control (scope-revoke-session): nothing of another Mac waits (RC-18).
      const CANCELLED='대기 요청은 남기지 않고 취소했습니다.';
      try{
        try{await this.scope.requestApproval(this.caller(c),c.id,{kind:'desktop'},remoteAccessLabel(c.remote!,c.code));}
        catch(error){
          // A Control process found older just now (it refused the request's wait as approval-expired) is named as such.
          if(controlOutdated(this.scope.lastNative()))throw computerUseRemoteRefusal('REMOTE_CONTROL_UPDATE_REQUIRED',CANCELLED);
          throw computerUseRemoteRefusal('REMOTE_PEER_NOT_READY',`${error instanceof Error?error.message:''} ${CANCELLED}`.trim());
        }
        for(let read=0;read<2;read++){
          if(read)await this.sleep(REMOTE_GRANT_READ_GAP_MS);
          scoped=await this.scope.managementStatus();admitted();
          if(mine(scoped))return {success:true,state:'granted',guidance:REMOTE_GRANTED};
        }
      }catch(error){
        this.scope.endSession(c.id);
        // A refusal with its code (blocked meanwhile, not ready) or the connection ending stays as it is; anything else
        // (a grant read that threw: an approval answer it could not verify) did not open a grant and has no code of its own.
        if(typeof (error as {code?:unknown})?.code==='string'||ended())throw error;
        throw computerUseRemoteRefusal('REMOTE_PEER_NOT_READY',`${error instanceof Error?error.message:''} ${CANCELLED}`.trim());
      }
      this.scope.endSession(c.id);
      const native=scoped.native as Record<string,any>;
      throw controlOutdated(native)?computerUseRemoteRefusal('REMOTE_CONTROL_UPDATE_REQUIRED',CANCELLED)
        :computerUseRemoteRefusal('REMOTE_PEER_NOT_READY',`${remoteNotReadyDetail(native)??'잠겨 있을 수 있습니다.'} ${CANCELLED}`);
    }finally{this.accessRequesting=false;}
  }
  private remoteKeyOf(c:Connection){for(const[key,x]of this.connections)if(x===c)return key;return '';}
  /** Ends one connection now (its grants, Control requests and credential), as disconnect does. */
  private drop(c:Connection){const key=this.remoteKeyOf(c);if(key){this.connections.delete(key);this.end(c);}else this.scope.endSession(c.id);}
  /**
   * One call from an AI on another Mac, after the receiving host has opened its sealed box (RC-1). `sessionKey` is the
   * remote session (32 hex), `peer` who sent it as the mailbox recorded it. The connection is made on its first scope
   * call, never by a heartbeat; it lasts the same 75 s lease. Only the whole-Mac scope operations exist for it (RC-3).
   * A refusal before anything reached Control is an Error with a `code` from COMPUTER_USE_REMOTE_REFUSALS.
   */
  async remote(sessionKey:unknown,peerValue:unknown,body:unknown):Promise<Record<string,any>>{
    if(typeof sessionKey!=='string'||!CONNECTION_TAG.test(sessionKey))throw Error('원격 연결을 확인하지 못했습니다.');
    const peer=parseRemotePeer(peerValue);
    if(!plain(body)||typeof body.operation!=='string')throw Error('컴퓨터 유즈 요청을 확인하세요.');
    const key=hash(['remote',peer.deviceId,peer.instance,sessionKey].join('\0')),operation=body.operation;
    const endThis=()=>{const c=this.connections.get(key);if(c){this.connections.delete(key);this.end(c);}};
    if(operation==='disconnect'){if(!exact(body,['operation']))throw Error('연결 종료 요청을 확인하세요.');endThis();return {success:true};}
    if(this.receiveAuthorization)await this.refreshReception();
    const refused=this.remoteRefusalFor(peer);if(refused){endThis();throw computerUseRemoteRefusal(refused);}
    if(operation==='heartbeat'){
      // Renews the lease only: no connection is made, and no grant's last use moves (RC-9 — idle hand-over still works).
      if(!exact(body,['operation']))throw Error('잘못된 연결 확인입니다.');this.reap();
      const c=this.connections.get(key);if(!c)return {success:true,active:false};c.until=this.now()+LEASE_MS;return {success:true,active:true};
    }
    if(!REMOTE_OPERATIONS.has(operation))throw computerUseRemoteRefusal('REMOTE_OPERATION_REFUSED');
    // Elements (observe elements, act) are this Mac's own AIs' for now: another Mac's reading would bypass the receive
    // restrictions that shape a remote observation (app names), and its size is not budgeted in a reply frame.
    if(operation==='scope-observe'&&body&&typeof body==='object'&&['elements','bundleId','find','waitMs','gone'].some(k=>k in body))throw computerUseRemoteRefusal('REMOTE_OPERATION_REFUSED');
    const appScope=this.access.enabled&&this.access.scope.kind==='application';
    if(appScope&&operation!=='scope-status'){const c=this.connections.get(key);if(c)this.scope.endSession(c.id);throw computerUseRemoteRefusal('REMOTE_APP_SCOPE_ACTIVE');}
    const c=this.touchRemote(key,peer);
    if(operation==='scope-request-access'){
      if(!exact(body,['operation']))throw Error('승인 요청에는 범위·이름·권한을 넣을 수 없습니다.');
      return this.requestRemoteAccess(c);
    }
    const result=await this.scope.agent(this.caller(c),body);
    if(operation!=='scope-status')return result;
    this.standing=this.scope.knownStanding();
    // The switch's kind only: which application this Mac's person allowed its own AIs is not the other Mac's to read.
    const {scope:switched,...access}=this.publicAccess() as {scope?:ComputerUseScope;enabled:boolean;standing?:{since:number}};
    const outdated=!this.standing&&controlOutdated(result.native as Record<string,any>);
    return {...result,success:true,connection:{id:c.id,code:c.code,label:c.label,scope:'remote-connection'},available:this.channel.available,restartRequired:this.startedAvailable&&!this.channel.available,
      access:switched?{...access,scope:{kind:switched.kind}}:access,remote:{allowRemote:true,standing:!!this.standing,appScope},
      guidance:appScope?COMPUTER_USE_REMOTE_REFUSALS.REMOTE_APP_SCOPE_ACTIVE:outdated?COMPUTER_USE_REMOTE_REFUSALS.REMOTE_CONTROL_UPDATE_REQUIRED
        :!this.standing?COMPUTER_USE_REMOTE_REFUSALS.REMOTE_NEEDS_STANDING:typeof result.guidance==='string'?result.guidance:REMOTE_READY};
  }
  /** Open grants held by AIs of other Macs: for the receiving host's notices and the sending side's chain guard (RC-13). */
  remoteGrants(){
    const byId=new Map([...this.connections.values()].filter(c=>c.remote).map(c=>[c.id,c]));
    return this.scope.grantHolders().flatMap(g=>{const c=byId.get(g.sessionId);return c?[{connectionId:c.id,grantId:g.grantId,deviceId:c.remote!.deviceId,deviceName:c.remote!.deviceName,deviceCode:c.remote!.deviceCode,connection:c.remote!.instance,person:g.person}]:[];});
  }
  hasIncomingRemoteGrant(){return this.remoteGrants().length>0;}
  private remoteSummary(){
    const legacy=this.remoteSettings(),local=this.receiveSettings(),native=this.receiveAuthorization?.current(),link=this.link();
    // After this Mac registers again (`rebindable`) the stored allowance names the old registration: it is off for this one
    // until the person turns it on again through Control. The blocks still show and still apply.
    const devices=new Map(local.settings.blockedDevices.map(d=>[d.deviceId,d]));
    for(const deviceId of native?.policy.blockedDevices??[])if(!devices.has(deviceId))devices.set(deviceId,{deviceId,name:'기기',since:0});
    const connections=new Map<string,ComputerUseRemoteSettings['blockedConnections'][number]>();
    for(const b of [...local.settings.blockedConnections,...(native?.policy.blockedConnections??[])]){
      const key=b.deviceId+b.instance;
      if(b.until>this.now()&&b.until>(connections.get(key)?.until??0))connections.set(key,b);
    }
    const unreadable=local.unreadable||!!this.receiveAuthorization&&!native;
    const review=this.receiveAuthorization?.reviewState();
    let accepting=false;try{accepting=this.acceptRemote()===true;}catch{}
    if(this.receiveAuthorization&&native?.authorized!==true)accepting=false;
    let profileReady:boolean|undefined;if(link)try{profileReady=link.profileReady()===true;}catch{profileReady=false;}
    return {accepting,...(this.receiveAuthorization?{restorationSupported:true,
      receptionReview:review&&review.id===this.receiveReviewUnconfirmed?{...review,state:'unknown'}
        :review&&review.id===this.pendingReceiveChange?.id?{...review,state:'pending'}:review,
      nativeAuthorized:native?.authorized===true,...(native?.rebindable===true?{rebindable:true}:{})}:{}),
      allowRemote:!unreadable&&local.settings.allowRemote&&(!native||native.authorized&&native.policy.allowRemote),
      blockedDevices:structuredClone([...devices.values()]),blockedConnections:structuredClone([...connections.values()]),
      noticeShown:legacy.settings.noticeShown,...(unreadable?{settingsUnreadable:true}:{}),...(profileReady===undefined?{}:{profileReady})};
  }
  private link():ComputerUseRemoteLink|null{try{return this.remoteLink?.()??null;}catch{return null;}}
  /**
   * The person's remote switches from this Mac's panel (management route only). Turning receiving off or blocking ends
   * the matching remote connections at once, with their grants and anything they asked Control for (RC-10).
   * `block.connection` is a connection tag from the status rows: that connection is blocked for `minutes` (default 30);
   * without it the device stays blocked until the person unblocks it.
   */
  private async setRemote(body:Record<string,any>){
    const keys=Object.keys(body).filter(k=>k!=='operation');
    if(!keys.length||keys.some(k=>!['allowRemote','block','unblock','noticeShown'].includes(k)))throw Error('다른 Mac의 AI 설정 요청을 확인하세요.');
    if('allowRemote'in body&&typeof body.allowRemote!=='boolean')throw Error('다른 Mac의 AI 받기 설정을 확인하세요.');
    if('noticeShown'in body&&body.noticeShown!==true)throw Error('안내 확인 요청을 확인하세요.');
    // Until Control owns an authenticated, revision-bound commit, never expand permissions through this route.
    // Reject mixed requests too: no part may be reported as applied after an expansion was refused.
    if((body.allowRemote===true||'unblock'in body)&&!this.receiveAuthorization)throw Error('이 버전에서는 다른 Mac의 AI 받기를 켜거나 막기를 풀 수 없습니다. Control 인증 기능이 준비된 버전이 필요합니다.');
    let block:{deviceId:string;name:string;connection?:string;minutes:number}|undefined,unblock:string|undefined;
    if('block'in body){
      const b=body.block;
      if(!plain(b)||Object.keys(b).some(k=>!['deviceId','name','connection','minutes'].includes(k))||typeof b.deviceId!=='string'||!DEVICE_ID.test(b.deviceId.toLowerCase())
        ||'name'in b&&(typeof b.name!=='string'||b.name.length>200)||'connection'in b&&(typeof b.connection!=='string'||!CONNECTION_TAG.test(b.connection))
        ||'minutes'in b&&(!('connection'in b)||!Number.isSafeInteger(b.minutes)||b.minutes<1||b.minutes>REMOTE_BLOCK_MAX_MINUTES))throw Error('막을 기기나 연결을 확인하세요.');
      const deviceId=b.deviceId.toLowerCase(),live=[...this.connections.values()].find(c=>c.remote?.deviceId===deviceId);
      block={deviceId,name:typeof b.name==='string'?remoteDeviceName(b.name):live?.remote!.deviceName??'이름 없음',...(typeof b.connection==='string'?{connection:b.connection}:{}),minutes:typeof b.minutes==='number'?b.minutes:REMOTE_CONNECTION_BLOCK_MINUTES};
    }
    if('unblock'in body){
      if(!exact(body.unblock,['deviceId'])||typeof body.unblock.deviceId!=='string'||!DEVICE_ID.test(body.unblock.deviceId.toLowerCase()))throw Error('풀 기기를 확인하세요.');
      unblock=body.unblock.deviceId.toLowerCase();
    }
    if(this.receiveAuthorization){
      if(body.allowRemote===true||unblock){
        if(block||body.allowRemote===false)throw Error('복구와 차단은 별도로 확인하세요.');
        if(this.receiveReviewStarting)throw Error('권한관리 인증을 이미 검토 중입니다.');
        await this.refreshReception();
        const overlay=this.receiveSettings();
        if(overlay.unreadable)throw Error('다른 Mac의 AI 수신 제한 기록을 확인할 수 없습니다.');
        if(this.receiveReviewStarting||this.pendingReceiveChange)throw Error('권한관리 인증을 이미 검토 중입니다.');
        this.receiveReviewStarting=true;
        try{
          const review=await this.receiveAuthorization.review({...((body.allowRemote===true)?{allowRemote:true}:{}),...(unblock?{unblockDevices:[unblock]}:{})},!overlay.settings.allowRemote);
          if(review)this.pendingReceiveChange={id:review.id,version:overlay.version,unblock,enable:body.allowRemote===true};
          return {success:true,restorationPending:review?.state==='pending'||review?.state==='approved',guidance:'공통 권한관리에서 사람이 복구를 인증해야 적용됩니다. 평소 연결에는 인증을 다시 요구하지 않습니다.',remote:this.remoteSummary()};
        }finally{this.receiveReviewStarting=false;}
      }
      if(body.allowRemote===false||block){
        this.endRemote(r=>body.allowRemote===false||r.deviceId===block?.deviceId&&(!block.connection||r.instance===block.connection));
        let overlaySaved=false,saveError:unknown;
        try{
          overlaySaved=this.recovery.changeReceiveRestrictions(row=>{
            const current=this.receiveOverlay(row);
            if(current.unreadable)throw Error('수신 제한 기록을 읽지 못했습니다.');
            return JSON.stringify(this.changedRemoteSettings(current.settings,body,block));
          });
          if(!overlaySaved||body.allowRemote===false)this.receiveRestrictionWriteFailed=!overlaySaved;
        }catch(error){this.receiveRestrictionWriteFailed=true;saveError=error;this.endRemote(()=>true);}
        try{
          await this.receiveAuthorization.restrict({...((body.allowRemote===false)?{allowRemote:false}:{}),...(block?{block:{deviceId:block.deviceId,...(block.connection?{connection:block.connection,minutes:block.minutes}:{})}}:{})});
        }catch{
          throw Error(overlaySaved
            ?'이 앱은 저장된 수신 제한을 적용하고 있습니다. Control에서 제한을 저장했는지는 확인하지 못했습니다. 현재 상태를 확인하세요.'
            :'수신 제한을 저장하지 못했습니다. 이 앱의 수신은 중단했지만 다시 시작한 뒤의 제한은 확인하지 못했습니다.');
        }
        if(!overlaySaved)throw Error('Control은 수신 제한을 적용했습니다. 이 앱의 수신은 중단했지만 제한 기록을 저장하지 못했습니다.',{cause:saveError});
        if(body.noticeShown!==true)return {success:true,remote:this.remoteSummary()};
        // The acknowledgment is presentation state only. Never overwrite the legacy permissions from this branch.
        body={noticeShown:true};
      }
    }
    const current=this.remoteSettings(),next=this.changedRemoteSettings(current.settings,body,block,unblock);
    // A stricter setting holds in memory even if the file cannot be written; a looser one waits for the file.
    const stricter=next.allowRemote===false&&current.settings.allowRemote||!!block,looser=next.allowRemote&&!current.settings.allowRemote||!!unblock||current.unreadable;
    let saved=true;
    try{this.remoteStore?.write(next);}catch{saved=false;}
    if(saved||stricter&&!looser){
      this.remoteState={settings:next,unreadable:saved?false:current.unreadable};
      if(!next.allowRemote)this.endRemote(()=>true);
      if(block)this.endRemote(r=>r.deviceId===block!.deviceId&&(!block!.connection||r.instance===block!.connection));
    }
    if(!saved)throw Error(stricter&&!looser?'설정을 파일에 저장하지 못했습니다. 지금은 적용됐지만 앱을 다시 시작하면 이전 설정으로 돌아갈 수 있습니다.':'설정을 파일에 저장하지 못해 바꾸지 않았습니다.');
    return {success:true,remote:this.remoteSummary()};
  }
  private clearRemoteDeviceBlocks(settings:ComputerUseRemoteSettings,deviceId:string){
    settings.blockedDevices=settings.blockedDevices.filter(d=>d.deviceId!==deviceId);
    settings.blockedConnections=settings.blockedConnections.filter(d=>d.deviceId!==deviceId);
  }
  private changedRemoteSettings(current:ComputerUseRemoteSettings,body:Record<string,any>,
    block?:{deviceId:string;name:string;connection?:string;minutes:number},unblock?:string){
    const now=this.now(),next=structuredClone(current);
    next.blockedConnections=next.blockedConnections.filter(b=>b.until>now);
    if(typeof body.allowRemote==='boolean')next.allowRemote=body.allowRemote;
    if(body.noticeShown===true)next.noticeShown=true;
    if(unblock)this.clearRemoteDeviceBlocks(next,unblock);
    if(block?.connection){
      const previous=next.blockedConnections.find(b=>b.deviceId===block!.deviceId&&b.instance===block!.connection);
      next.blockedConnections=next.blockedConnections.filter(b=>!(b.deviceId===block!.deviceId&&b.instance===block!.connection));
      if(next.blockedConnections.length>=REMOTE_BLOCKED_CONNECTIONS_MAX)throw Error(`끊은 연결이 ${REMOTE_BLOCKED_CONNECTIONS_MAX}개입니다. 기존 연결의 차단이 끝난 뒤 다시 시도하세요.`);
      next.blockedConnections.push({deviceId:block.deviceId,instance:block.connection,until:Math.max(previous?.until??0,now+block.minutes*60_000)});
    }else if(block&&!next.blockedDevices.some(d=>d.deviceId===block!.deviceId)){
      if(next.blockedDevices.length>=REMOTE_BLOCKED_DEVICES_MAX)throw Error(`막은 기기가 ${REMOTE_BLOCKED_DEVICES_MAX}대입니다. 필요 없는 막기를 먼저 푸세요.`);
      next.blockedDevices.push({deviceId:block.deviceId,name:block.name,since:now});
    }
    next.changedAt=now;
    return next;
  }
  private end(connection:Connection){
    this.hands.stop(connection.id);this.handsSteps?.forget(mcpHandsOwner(connection.id));
    this.effort.end(connection.id);
    this.accessAsked.delete(connection.id);
    this.registry.retire(connection.id);this.host.endSession(connection.id);
    this.scope.endSession(connection.id);
    for(const[id,p]of this.pending)if(p.connection===connection)this.pending.delete(id);
    this.channel.retire!({operation:'revoke-session',sessionId:connection.id});
  }
  reap(){for(const[key,c]of this.connections)if(c.until<=this.now()||!this.registry.authenticate(c.credential)) {this.connections.delete(key);this.end(c);}}
  private async syncApprovals(){
    if(this.syncing||!this.channel.available)return;this.syncing=true;
    try{for(const[id,p]of this.pending){
      if(p.connection.until<=this.now()||computerCallerGeneration(p.caller)!==p.generation){this.pending.delete(id);continue;}
      const result=await this.channel.request({operation:'approval-status',approvalId:id,caller:{...p.request.caller,generation:p.generation}});
      if(!this.pending.has(id)||computerCallerGeneration(p.caller)!==p.generation)continue;
      if(result.success!==true||['denied','cancelled','expired','unknown','consumed'].includes(result.state)||p.request.expiresAt<=this.now()){
        this.pending.delete(id);this.approvals.cancel(id);continue;
      }
      if(result.state!=='approved')continue;
      if(typeof result.helperPublicKey!=='string'||!/^[A-Za-z0-9+/]{87}=$/.test(result.helperPublicKey))throw Error('승인 공개키를 확인하지 못했습니다.');
      const key=Buffer.from(result.helperPublicKey,'base64');if(key.length!==65||key[0]!==4)throw Error('승인 공개키가 올바르지 않습니다.');
      this.publicKey=key;
      // The host verifies nonce, exact target/caller/generation/expiry and signature before opening the native grant.
      let opened:Awaited<ReturnType<ComputerUseHost['grant']>>;
      try{opened=await this.host.grant(result.approval);}
      catch(error){
        // No request reached Control: retain the same native approval for the next status read. Never create a
        // replacement approval, queue input or repeat a bind whose delivery could have happened.
        if((error as {notDispatched?:boolean})?.notDispatched===true)continue;
        this.pending.delete(id);this.approvals.cancel(id);throw error;
      }
      const pending=this.pending.delete(id);
      if(!pending||computerCallerGeneration(p.caller)!==p.generation){this.host.revoke(opened.id);continue;}
      p.connection.grants.set(opened.id,{grant:opened.grant,epoch:opened.epoch,expiresAt:opened.expiresAt});
    }}finally{this.syncing=false;}
  }
  private ownGrants(connection:Connection){
    const current=this.host.list().filter(g=>g.caller.sessionId===connection.id);
    for(const[id]of connection.grants)if(!current.some(g=>g.id===id))connection.grants.delete(id);
    return current.map(g=>({...g,grant:connection.grants.get(g.id)?.grant}));
  }
  private rememberNativeStatus(result:Record<string,any>){
    let value:Record<string,unknown>;
    if(result.success===true&&result.protocolVersion===COMPUTER_USE_CONTROL_PROTOCOL&&result.workerProtocol===COMPUTER_USE_WORKER_PROTOCOL&&result.backgroundOnly===true&&typeof result.accessibility==='boolean'&&typeof result.secureInput==='boolean'){
      // `capture` says whether this Control can take capture/click at all; permissions are still checked per request.
      value={state:!result.accessibility?'accessibility-required':result.secureInput?'secure-input':'ready',
        capture:controlAdvertisesScreen(result)?'supported':'control-update-required'};
    }else if(result.success===false){
      value={state:'unavailable',...(typeof result.code==='string'&&NATIVE_STATUS_CODES.has(result.code)?{code:result.code}:{})};
    }else value={state:'unknown'};
    this.nativeStatus={observedAt:this.now(),value};
  }
  private cachedNativeStatus(){
    if(!this.channel.available)return {state:'unavailable'};
    const cached=this.nativeStatus,age=cached?this.now()-cached.observedAt:-1;
    return cached&&age>=0&&age<=NATIVE_STATUS_CACHE_MS?{...cached.value,observedAt:cached.observedAt}:{state:'unknown'};
  }
  async agent(instance:unknown,label:unknown,body:unknown,origin:ComputerCallerOrigin|null=null):Promise<Record<string,any>>{
    if(!plain(body)||typeof body.operation!=='string')throw Error('컴퓨터 유즈 요청을 확인하세요.');
    if(body.operation==='disconnect'){
      if(!exact(body,['operation'])||typeof instance!=='string'||!/^[a-f0-9]{64}$/.test(instance))throw Error('연결 종료 요청을 확인하세요.');
      const c=this.connections.get(hash(instance));if(c){this.connections.delete(hash(instance));this.end(c);}return {success:true};
    }
    const fresh=typeof instance==='string'&&!this.connections.has(hash(instance));
    const connection=this.touch(instance,label,body.operation!=='heartbeat',origin);
    // The registering request waits for its host read, so the socket it is read from is still this caller's.
    if(fresh)await connection.host;
    if(body.operation==='heartbeat'){if(!exact(body,['operation']))throw Error('잘못된 연결 확인입니다.');return {success:true};}
    if(body.operation==='live-hands'){
      if(!exact(body,['operation','request']))throw Error('라이브 핸즈 요청을 확인하세요.');
      return this.liveHands(connection,parseLiveHandsRequest(body.request));
    }
    // The caller's host decides whether its own app's change goes to a helper Workroom (src/computerUseEffortHelper.ts).
    // A boundary decides at once whether a helper can take the own app; the standing allowance must be known for that.
    // Status too (2026-12-14, v4379): right after a restart it otherwise told the person 「컴퓨터 유즈가 꺼져」 while the
    // standing allowance was on.
    if(body.operation==='effort-boundary'||body.operation==='effort-status')await this.refreshStanding().catch(()=>{});
    if(body.operation.startsWith('hands-')){
      const command=parseHandsTool({...body,operation:body.operation.slice(6)});
      if(command.operation==='stop'){
        const step=this.handsSteps?.stop(mcpHandsOwner(connection.id));
        return step?.stopped?{success:true,state:step.dispatched?'in-flight':'cancelled',notice:step.dispatched?'이미 보낸 동작이 있습니다. look으로 결과를 확인하세요.':'대기 중인 단계를 멈췄습니다.'}:this.hands.stop(connection.id);
      }
      if(command.operation!=='press')return this.handsStep(connection,command);
      const {grant,epoch,requestId,...target}=command;
      const caller=this.caller(connection);
      const active=()=>!this.disposed&&!!this.registry.authenticate(connection.credential)&&this.now()<connection.until;
      return this.hands.press(connection.id,'mcp',target,requestId,async()=>{
        // Use the original generation, caller host and scope. Never obtain a Live grant for an MCP caller.
        let current:(()=>boolean)|undefined;
        if(target.mode==='jev'){
          const {grants}=await this.scope.agentStatus(caller);
          const approved=grants.find(g=>g.grant===grant&&g.epoch===epoch&&g.owner==='agent'&&!g.busy&&
            (g.scope.kind==='desktop'||g.scope.application.bundleId.toLowerCase()===target.bundleId.toLowerCase()));
          if(!approved)throw Error('승인 범위를 확인하세요.');
          current=()=>this.scope.handsGrantCurrent(caller,approved.id,epoch);
        }
        return {
          current,
          observe:()=>this.scope.agent(caller,{operation:'scope-observe',grant,epoch,elements:true,bundleId:target.bundleId}),
          press:(observationId,ref,id)=>this.scope.agent(caller,{operation:'scope-act',grant,epoch,observationId,ref,requestId:id,action:'press'}),
        };
      },active);
    }
    if(body.operation.startsWith('effort-')){
      let result:Record<string,any>;
      try{result=await this.effort.agent(connection.id,body,async request=>({success:true,...await this.scope.agent(this.caller(connection),request)}),await connection.host);}
      catch(error){
        // A refusal carries its code, the person's one sentence and this Mac's readiness (slice 1 of the effort coverage
        // audit, 2026-12-12): the asking AI relays the sentence once instead of the person never hearing of it.
        if(error instanceof EffortRefusal)error.data={code:error.code,personLine:error.personLine,readiness:this.aiEffortReadiness()};
        throw error;
      }
      if(body.operation!=='effort-status')return result;
      // 「켜짐」 is not the same as working: the AI reads why it cannot act now, and the one sentence to tell the person.
      const readiness=this.aiEffortReadiness(),block=this.effortBlock();
      return {...result,mode:this.desktopEffortMode,readiness,
        ...(block&&block.code!=='switch-off'&&block.code!=='unsupported'?{personLine:EFFORT_ATTENTION_PERSON_LINES[block.code],
          guidance:`지금은 동작하지 않습니다: ${block.message} 이 상태에서 boundary를 보내면 거절됩니다. personLine을 이 대화에서 사람에게 한 번 그대로 전하고, 같은 단계를 다시 보내지 마세요. 다시 동작하면: ${result.guidance}`}:{})};
    }
    if(body.operation==='status'){
      if(!exact(body,['operation']))throw Error('상태 요청을 확인하세요.');if(this.receiveAuthorization)try{await this.refreshReception();}catch{}await this.syncApprovals();
      // Do not add an RPC on this shared channel: a slow helper status can occupy it or retire
      // live grants. Only reuse a recent result from the existing management status request.
      const native=this.cachedNativeStatus();
      return {success:true,connection:{id:connection.id,code:connection.code,label:connection.label,scope:'mcp-connection'},available:this.channel.available,restartRequired:this.startedAvailable&&!this.channel.available,
        native,
        grants:this.ownGrants(connection).filter(grant=>grant.caller.lane!==LIVE_HANDS_LANE),pending:[...this.pending.values()].filter(p=>p.connection===connection).map(p=>({expiresAt:p.request.expiresAt})),
        guidance:'available은 앱 연결 상태입니다. native는 관리 화면이 최근 확인한 Control 상태이며 확인 전이거나 오래되면 unknown입니다. 창 조작에는 이 AI 연결의 별도 승인이 필요합니다. AgentsToZ의 도구 및 설정 → 화면 공유·원격 접속 → 컴퓨터 유즈에서 연결과 창을 선택하고 Control 앱에서 승인하세요. 연결은 개별 대화와 다를 수 있습니다. native.capture가 control-update-required이면 Control을 업데이트하기 전에는 capture/click을 쓸 수 없습니다.'};
    }
    if(body.operation==='scope-release'){
      parseComputerScopeAgentRequest(body);
      const caller=this.caller(connection);
      await this.scope.agentStatus(caller);
      // Checked again after the fresh Control read: an effort step of this connection may have started during it.
      const settled=()=>{if(this.effort.hasUnsettledInput(connection.id))throw Error('에포트 조작이나 영수증 확인이 남아 있어 허용을 내려놓을 수 없습니다.');};
      settled();
      return await this.scope.releaseDesktopChecked(caller,settled);
    }
    if(body.operation==='scope-request-access'){
      if(Object.hasOwn(body,'applicationBundleId'))return this.requestAccess(connection,parseComputerUseApplicationCheck(body));
      if(!exact(body,['operation']))throw Error('승인 요청에는 범위·이름·권한을 넣을 수 없습니다.');
      return this.requestAccess(connection);
    }
    if(body.operation==='scope-status'){
      const applicationBundleId=Object.hasOwn(body,'applicationBundleId')?parseComputerUseApplicationCheck(body):undefined;
      if(applicationBundleId===undefined)parseComputerScopeAgentRequest(body);
      const caller=this.caller(connection);
      const result=await this.scope.agentStatus(caller);
      // The status just read Control (at most 10 s old): after an app restart the standing allowance is how it is on.
      this.standing=this.scope.knownStanding();const on=this.effectiveAccess().enabled;
      const status={...result,success:true,connection:{id:connection.id,code:connection.code,label:connection.label,scope:'mcp-connection'},available:this.channel.available,restartRequired:this.startedAvailable&&!this.channel.available,
        access:this.publicAccess()};
      if(applicationBundleId!==undefined){
        const state=this.applicationStatus(caller,await connection.host,applicationBundleId,result);
        return {...status,applicationTarget:{bundleId:applicationBundleId,state},guidance:undefined};
      }
      return {...status,
        // The host's own word (the person holds the Mac from the Control bar) comes before the request-access hint.
        guidance:(on&&typeof result.guidance==='string'?result.guidance:on?`${this.unknownPendingGuidance()+(this.standing?'grant가 없으면 request-access를 한 번 보내세요. 상시 허용이 켜져 있어 사람의 승인 없이 바로 허용됩니다.':'grant가 없으면 request-access를 한 번 보내 승인을 요청하세요. 범위는 사람이 켠 설정을 따릅니다.')} ${COMPUTER_USE_REMOTE_DESKTOP_NOTE}`:ACCESS_OFF)+(on&&this.effort.automation().enabled?EFFORT_HINT:'')};
    }
    if(body.operation.startsWith('scope-'))return withProtectedPromptHint(this.scope.agent(this.caller(connection),body));
    return this.host.agent(this.caller(connection),body);
  }

  /** Control's standing allowance (whole Mac, with or without single apps) is on, read from Control and not paused: a
   *  helper's request-access is approved by Control itself, nobody is asked. The person's own access switch alone is not
   *  enough — a helper's request would then wait for the person. */
  private standingApprovesHelper(){
    const access=this.effectiveAccess();
    return access.enabled&&access.scope.kind==='desktop'&&!!this.standing&&this.scope.standingCovers('desktop')&&!this.scope.standingPaused();
  }

  private async requestWindowApproval(c:Connection,caller:AuthenticatedComputerCaller,target:ReturnType<typeof parseComputerTarget>,label:string,onRequested?:(id:string)=>void){
    const generation=computerCallerGeneration(caller);
    if(!generation)throw Error('AI 연결이 끝났습니다.');
    this.scope.assertApplicationAvailable({kind:'application',application:target},c.id);
    const request=this.host.requestApproval(caller,target,label);
    onRequested?.(request.approvalId);
    this.pending.set(request.approvalId,{connection:c,caller,generation,request,label});
    let result:Record<string,any>;
    try{result=await this.channel.request({...request,operation:'request-approval',caller:{...request.caller,generation},label});}
    catch(error){
      if((error as {notDispatched?:boolean})?.notDispatched===true){this.pending.delete(request.approvalId);this.approvals.cancel(request.approvalId);}
      throw Error('승인 요청의 전달이 미확인입니다. 대기 상태를 확인하고 새 요청으로 자동 재전송하지 마세요.');
    }
    if(computerCallerGeneration(caller)!==generation||!this.pending.has(request.approvalId))throw Error('AI 연결이 끝나 승인 요청을 취소했습니다.');
    if(result.success!==true){if(result.notDispatched===true){this.pending.delete(request.approvalId);this.approvals.cancel(request.approvalId);}throw Error('승인 요청의 전달을 확인하지 못했습니다. 대기 상태를 확인하고 새 요청으로 자동 재전송하지 마세요.');}
    return {success:true,approvalId:request.approvalId,state:'pending',expiresAt:request.expiresAt};
  }

  private async liveHands(connection:Connection, request:ReturnType<typeof parseLiveHandsRequest>){
    const current=()=> connection.until > this.now() && !!this.registry.authenticate(connection.credential);
    if(request.operation==='start'){
      if(connection.liveHandsStarting)throw Error('라이브 핸즈 요청을 준비 중입니다.');
      if(connection.liveHands&&!connection.liveHands.stopped){
        throw Error('먼저 이 대화의 라이브 핸즈 세션을 끝내세요.');
      }
      connection.liveHandsStarting=true;
      const revocation=this.liveHandsRevocation;
      try {
        const host=await connection.host;
        if(!current()||host.state!=='known'||!callerHostOwns(host,LIVE_HANDS_BUNDLE)||!this.channel.available)
          throw Error('이 Mac의 Codex Desktop과 서명된 AgentsToZ Control 연결을 확인하세요.');
        const selected=await this.channel.request({operation:'live-hands-target'});
        if(!current()||revocation!==this.liveHandsRevocation)throw Error('라이브 핸즈 요청이 종료됐습니다.');
        if(selected.success!==true)throw Error(['invalid-request','operation-not-allowed'].includes(selected.code)
          ?'Live Hands를 지원하는 AgentsToZ Control이 필요합니다.'
          :'사용할 ChatGPT 창을 앞으로 가져온 뒤 시작하세요.');
        const target=parseComputerTarget(selected.target,LIVE_HANDS_LANE);
        if(this.pending.size||this.host.list().some(grant=>!grant.halted))
          throw Error('다른 컴퓨터 유즈 승인 또는 작업이 진행 중입니다.');
        const previous=connection.liveHands;
        if(previous){
          this.registry.retireCredential(previous.credential);
          for(const grant of this.ownGrants(connection).filter(grant=>grant.caller.lane===LIVE_HANDS_LANE))this.host.revoke(grant.id);
        }
        const credential=this.registry.issue({sessionId:connection.id,lane:LIVE_HANDS_LANE});
        const caller=this.registry.authenticate(credential)!;
        const session:LiveHandsConnection={id:randomUUID(),credential,caller,stopped:false};
        connection.liveHands=session;
        const label='Live Hands · ChatGPT · 연결 '+connection.code.slice(0,8);
        try {
          const pending=await this.requestWindowApproval(connection,caller,target,label,id=>{session.approvalId=id;});
          return {...pending,sessionId:session.id,guidance:'AgentsToZ Control에서 요청한 ChatGPT 창을 확인하고 승인하세요. 승인 뒤 같은 창으로 돌아오세요.'};
        } catch(error) {
          if(session.approvalId&&this.pending.has(session.approvalId))
            return {success:true,state:'approval-unconfirmed',sessionId:session.id,guidance:'Control의 기존 승인 요청을 확인하세요.'};
          session.stopped=true;
          this.registry.retireCredential(credential);
          throw error;
        }
      } finally {connection.liveHandsStarting=false;}
    }
    const session=connection.liveHands;
    if(!session||session.id!==request.sessionId||!current()||!this.registry.authenticate(session.credential))
      throw Error('이 대화의 라이브 핸즈 세션을 확인하세요.');
    if(request.operation==='status')await this.syncApprovals();
    if(!current()||connection.liveHands!==session)throw Error('AI 연결이 끝났습니다.');
    const grant=this.ownGrants(connection).find(grant=>grant.caller.lane===LIVE_HANDS_LANE);
    if(request.operation==='stop'){
      session.stopped=true;
      if(session.approvalId){
        this.pending.delete(session.approvalId);
        this.approvals.cancel(session.approvalId);
      }
      try {
        if(grant?.grant&&!grant.halted)
          await this.host.agent(session.caller,{operation:'request-human',grant:grant.grant,epoch:grant.epoch});
      } finally {
        // Cancels a native approval even while LocalAuthentication is open. Preserve the host's receipts.
        const generation=computerCallerGeneration(session.caller);
        if(generation)this.channel.retire!({operation:'live-hands-stop',caller:{...session.caller,generation}});
      }
      return {success:true,state:'stopped'};
    }
    if(request.operation==='status'){
      if(session.stopped)return {success:true,state:'stopped'};
      if(grant?.halted){session.stopped=true;return {success:true,state:'halted'};}
      if(grant?.grant)return {success:true,state:'ready'};
      if(session.approvalId&&this.pending.has(session.approvalId))return {success:true,state:'approval-pending'};
      session.stopped=true;
      return {success:true,state:'approval-ended'};
    }
    if(!grant?.grant||(session.stopped&&request.operation!=='receipt'))throw Error('유효한 Live Hands 창 승인이 필요합니다.');
    if(request.operation==='point')return this.host.pointLiveHands(session.caller,grant.grant,request.observationId,request.element);
    const base={grant:grant.grant,epoch:grant.epoch,operation:request.operation};
    if(request.operation==='observe')return this.host.agent(session.caller,base);
    if(request.operation==='receipt')return this.host.agent(session.caller,{...base,requestId:request.requestId});
    return this.host.agent(session.caller,{...base,requestId:request.requestId,observationId:request.observationId,element:request.element});
  }

  private canWritePaseoEffort(){
    return this.platform==='darwin'&&this.channel.available&&this.desktopEffortMode==='auto'&&!!this.standing
      &&(this.standingApprovesHelper()||this.liveStandingAppAllowed());
  }
  private liveStandingAppAllowed(){
    const access=this.effectiveAccess();
    return access.enabled&&access.scope.kind==='desktop'&&this.scope.standingCovers('application')&&!this.scope.standingPaused();
  }
  async reserveLiveAppLaunch(allowed:()=>boolean):Promise<HandsLaunchReservation>{
    if(this.platform!=='darwin')return {refused:'control-unavailable'};
    return this.scope.reserveHandsLaunch(allowed);
  }
  /** Launching a signed, named app does not mint permission to control its windows. */
  async liveAppLaunchAccess(bundleId:string,allowed:()=>boolean):Promise<()=>boolean>{
    if(!allowed()||this.platform!=='darwin'||!this.channel.available)return ()=>false;
    const {native}=await this.scope.refreshCapability();
    this.standing=this.scope.knownStanding();
    return ()=>{
      if(!allowed()||!this.channel.available||native?.success!==true||native.secureInput!==false||this.scope.standingPaused())return false;
      const access=this.effectiveAccess();
      if(!access.enabled)return false;
      return access.scope.kind==='application'
        ?access.scope.application.bundleId.toLowerCase()===bundleId.toLowerCase()
        :this.standingApprovesHelper();
    };
  }
  private async findLiveStandingApp(bundleId:string,acceptsPid?:(pid:number)=>boolean):Promise<LiveAppScope|null>{
    if(!this.liveStandingAppAllowed())return null;
    const reply=await this.channel.request({operation:'scope-catalog'});
    if(reply.success!==true||!Array.isArray(reply.applications)||reply.applications.length>100)return null;
    const applications=reply.applications.flatMap((row:unknown)=>{
      if(!plain(row))return [];
      try{
        const app=parseComputerScopeApplication(row.application);
        return app.bundleId.toLowerCase()===bundleId&&(acceptsPid?.(app.pid)??true)?[app]:[];
      }catch{return [];}
    });
    return applications.length===1?{kind:'application',application:applications[0]!}:null;
  }
  private async openLiveApplicationControl(owner:string,bundleId:string,allowed:()=>boolean,acceptsPid?:(pid:number)=>boolean,effortRequestId?:string,personAsked=false){
    bundleId=bundleId.toLowerCase();
    const block=(message:string):never=>{throw new LiveExternalInputBlocked(message);};
    if(!allowed()||!this.channel.available)return block('이 Mac의 서명된 아젠투지 유즈 연결과 모바일 권한을 확인하세요.');
    const ownerKey=hash(JSON.stringify([this.liveConnectionSalt,owner]));
    const instance=hash(JSON.stringify([ownerKey,bundleId,effortRequestId??null]));
    const connection=this.touch(instance,'AgentsToZ Live');
    const host:ComputerCallerHost={state:'known',bundleIds:['com.intenet.agentstozbycs','com.portmanager.portmanager']};
    connection.host=Promise.resolve(host);
    const caller=this.caller(connection);
    let state=await this.scope.agentStatus(caller);
    this.standing=this.scope.knownStanding();
    if(!allowed())return block('모바일 연결 권한이 변경되었습니다.');
    const access=this.effectiveAccess();
    const forbidden=this.applicationTargetBlock(host,bundleId);
    if(forbidden)return block(`아젠투지 유즈에서 대상 앱의 입력을 허용할 수 없습니다. (${forbidden})`);
    const selected=access.enabled&&access.scope.kind==='application'&&access.scope.application.bundleId.toLowerCase()===bundleId
      ?access.scope:null;
    const scoped=selected??await this.findLiveStandingApp(bundleId,acceptsPid)
      .catch(()=>block('Control의 대상 앱 목록을 읽지 못했습니다.'));
    if(!scoped||(selected&&acceptsPid?.(scoped.application.pid)===false))
      return block('아젠투지 유즈에서 대상 앱을 허용하고 원래 앱 창을 확인하세요.');
    const configured=()=>allowed()&&(selected
      ?this.sameAccess(this.effectiveAccess(),{enabled:true,scope:scoped})
      :this.liveStandingAppAllowed());
    if(!configured())return block('이 앱 또는 모바일 입력 권한이 변경되었습니다.');
    const scopedAccess={enabled:true as const,scope:scoped};
    let status=this.applicationStatus(caller,host,bundleId,state,scopedAccess,ownerKey);
    if(status==='approval-required'){
      const requested=await this.requestAccess(connection,bundleId,{scope:scoped,configured,ownerKey})
        .catch(error=>block(error instanceof Error?error.message:'Control 승인을 요청하지 못했습니다.'));
      if(requested.state!=='granted')return block('이 Mac의 Control에서 앱 입력을 승인한 뒤 같은 초안을 다시 보내세요.');
      state=await this.scope.agentStatus(caller);
      status=this.applicationStatus(caller,host,bundleId,state,scopedAccess,ownerKey);
    }
    if(status==='approval-pending')return block('이 Mac에서 앱 입력 승인을 기다리고 있습니다.');
    if(status==='person-has-control')return block('이 Mac의 사람이 직접 하기 중입니다.');
    if(status==='occupied')return block('다른 연결이 이 앱을 점유 중입니다. 사용자가 아젠투지 유즈에서 점유를 종료할 수 있습니다.');
    if(status!=='approved'||!configured())return block(`아젠투지 유즈에서 대상 앱 범위와 허용 상태를 확인하세요. (${status})`);
    const grant=state.grants.find(item=>sameComputerUseScope(item.scope,scoped));
    const grantSecret=grant?.grant;
    if(!grant||!grantSecret)return block('대상 앱의 입력 승인을 다시 확인하세요.');
    let released=false;
    const assertActive=()=>{
      if(released||!configured())return block('이 앱 또는 모바일 입력 권한이 변경되었습니다.');
    };
    const request=(body:Record<string,unknown>)=>{
      assertActive();
      const input={...body,grant:grantSecret,epoch:grant.epoch};
      return personAsked?this.scope.personAskedAgent(caller,input):this.scope.agent(caller,input);
    };
    return {
      request,
      current:()=>!released&&configured()&&this.scope.handsGrantCurrent(caller,grant.id,grant.epoch),
      status:async()=>{
        assertActive();
        const fresh=await this.scope.agentStatus(caller);
        const grants=fresh.grants.filter(item=>item.grant===grantSecret&&sameComputerUseScope(item.scope,scoped));
        return {success:fresh.native.success===true,grants};
      },
      verify:async()=>{
        assertActive();
        const fresh=await this.scope.agentStatus(caller);
        return configured()&&fresh.native.success===true
          &&this.applicationStatus(caller,host,bundleId,fresh,scopedAccess,ownerKey)==='approved'
          &&fresh.grants.some(item=>item.grant===grantSecret&&item.epoch===grant.epoch&&sameComputerUseScope(item.scope,scoped));
      },
      observeWindows:()=>{
        assertActive();
        return this.scope.observeWindowList(caller,grantSecret,grant.epoch,bundleId);
      },
      observePage:(find?:string)=>{
        assertActive();
        return this.scope.observePage(caller,grantSecret,grant.epoch,bundleId,find);
      },
      observeClaudeCode:()=>{
        assertActive();
        return this.scope.observeClaudeCode(caller,grantSecret,grant.epoch).catch(error=>block(error instanceof Error?error.message:'원래 Claude Code 대화의 입력칸을 확인하지 못했습니다.'));
      },
      release:()=>{
        released=true;
        this.scope.releaseAgentGrant(caller,grant.id);
      },
    };
  }
  /** Internal Live callers get only the approved application and two semantic input actions. */
  async liveApplicationInput(owner:string,bundleId:string,allowed:()=>boolean,acceptsPid?:(pid:number)=>boolean){
    const control=await this.openLiveApplicationControl(owner,bundleId,allowed,acceptsPid);
    const observe=()=>bundleId.toLowerCase()==='com.anthropic.claudefordesktop'
      ?control.observeClaudeCode()
      :control.request({operation:'scope-observe',elements:true});
    return {
      observe:()=>observe().catch(error=>{
        if(error instanceof LiveExternalInputBlocked)throw error;
        throw new LiveExternalInputBlocked(error instanceof Error?error.message:'아젠투지 유즈가 원래 작성창을 확인하지 못했습니다.');
      }),
      type:(observationId:string,ref:string,requestId:string,text:string)=>control.request({operation:'scope-act',action:'type',ref,requestId,text,observationId}),
      press:(observationId:string,ref:string,requestId:string)=>control.request({operation:'scope-act',action:'press',ref,requestId,observationId}),
      release:control.release,
    };
  }
  /** Local app workflows reuse the granted Control client. A standing desktop grant can
   * still target one app's AX tree, without asking for new app-scoped permission. */
  /** One step for an agent in any app, on that connection's own approved access. */
  private async handsStep(connection:Connection,command:{operation:'confirm';requestId:string}|{operation:keyof typeof HANDS_STEPS;step:Record<string,unknown>;requestId?:string}){
    if(!this.handsSteps)throw Error('이 기기에서는 핸즈 단계를 쓸 수 없습니다.');
    const owner=mcpHandsOwner(connection.id),id=command.requestId??'look_'+randomUUID();
    const active=()=>!this.disposed&&!!this.registry.authenticate(connection.credential)&&this.now()<connection.until;
    const result='step'in command
      ?await this.handsSteps.run(owner,HANDS_STEPS[command.operation],command.step,id,active)
      :await this.handsSteps.answer(owner,'응',id,active)??{state:'nothing-asked',message:'확인을 기다리는 단계가 없습니다. 다시 요청하세요.'};
    const {notice:_,...rest}=result;
    return {success:['opened','done','read','ask-person'].includes(result.state),...rest};
  }
  /** Opening something and sound touch no window, so no grant is spent on them. The person's hold and the agent's own approval still count. */
  private async handsStepReady(owner:string,tool:string):Promise<string|undefined>{
    const held='직접 조작 중이라 하지 않았습니다. 플로팅 창에서 이어서 맡기면 다시 할 수 있습니다.';
    const connection=[...this.connections.values()].find(c=>mcpHandsOwner(c.id)===owner);
    if(!connection){
      if(owner.startsWith(MCP_HANDS))return '컴퓨터 유즈 연결이 끝났습니다.';
      // Opening an app has this check of its own, with the reason it needs.
      return tool!=='hands_open_app'&&await this.scope.personHolds()?held:undefined;
    }
    if(await this.scope.personHolds())return held;
    const {grants}=await this.scope.agentStatus(this.caller(connection));
    return grants.some(g=>g.grant&&!g.halted&&g.owner!=='person')?undefined:HANDS_NEEDS_ACCESS;
  }
  private async handsStepControl(owner:string,bundleId:string,active:()=>boolean):Promise<HandsAgentControl>{
    const connection=[...this.connections.values()].find(c=>mcpHandsOwner(c.id)===owner);
    if(!connection){
      if(owner.startsWith(MCP_HANDS))throw Error('컴퓨터 유즈 연결이 끝났습니다.');
      // The reason is the AI's to hear (the person holds the Mac, the allowance is off), not a generic failure.
      const control=await this.liveHandsApplicationInput(owner,bundleId,active).catch(error=>{
        throw error instanceof LiveExternalInputBlocked?new HandsAgentBlocked(error.message):error;
      });
      return {current:()=>control.current(),observe:control.read,act:control.act,key:control.key,release:()=>control.release()};
    }
    // An agent works within what the person approved for it. Hands never borrows the call window's access for it.
    const host=await connection.host,blocked=host&&this.applicationTargetBlock(host,bundleId);
    if(blocked)throw new HandsAgentInput('이 앱은 이 연결에서 조작할 수 없습니다. ('+blocked+')');
    const caller=this.caller(connection);
    const grant=(await this.scope.agentStatus(caller)).grants.find(g=>g.grant&&!g.halted&&g.owner!=='person'&&
      (g.scope.kind==='desktop'||g.scope.kind==='application'&&g.scope.application.bundleId.toLowerCase()===bundleId.toLowerCase()));
    if(!grant?.grant)throw new HandsAgentInput(HANDS_NEEDS_ACCESS);
    const access={grant:grant.grant,epoch:grant.epoch};
    return {
      current:()=>active()&&this.scope.handsGrantCurrent(caller,grant.id,grant.epoch),
      observe:find=>this.scope.observePage(caller,access.grant,access.epoch,bundleId,find),
      act:(observationId,ref,action,requestId,text)=>this.scope.agent(caller,{operation:'scope-act',...access,observationId,ref,action,requestId,...(text===undefined?{}:{text})}),
      key:(observationId,applicationId,key,modifiers,requestId)=>this.scope.agent(caller,{operation:'scope-key',...access,observationId,applicationId,key,modifiers,requestId}),
      // The agent's approval outlives one step. It ends with its connection or when the person takes it back.
      release:()=>{},
    };
  }
  /** The call's held whole-Mac grant for this owner, or a new one from the standing allowance (LIVE_HANDS_HOLD_MS). */
  private async liveHandsHold(owner:string,ready:()=>boolean,host:ComputerCallerHost):Promise<LiveHandsHold>{
    // One opening at a time per owner: two steps at once share the grant instead of asking Control twice.
    for(let opening=this.liveHandsOpening.get(owner);opening;opening=this.liveHandsOpening.get(owner))await opening.catch(()=>{});
    this.expireLiveHandsHolds();
    const held=this.liveHandsHolds.get(owner);
    if(held){
      if(!held.ending&&this.scope.handsGrantCurrent(held.caller,held.grantId,held.epoch)){
        this.touch(hash(JSON.stringify([this.liveConnectionSalt,'live-hands',owner])),'AgentsToZ Live Hands');
        held.users++;clearTimeout(held.timer);this.scope.markIdleHold(held.grantId,false);
        return held;
      }
      // 「직접 하기」 on the bar: the person has this Mac until they hand it back there. Nothing here takes it from them.
      if(!held.ending&&this.scope.grantHolders().some(g=>g.grantId===held.grantId&&g.person))
        throw new LiveExternalInputBlocked('이 Mac의 사람이 직접 하기 중입니다. 플로팅 창에서 「AI에게 넘기기」를 누르면 이어서 합니다.');
      this.releaseLiveHandsHold(held);
    }
    const opening=(async()=>{
      const connection=this.touch(hash(JSON.stringify([this.liveConnectionSalt,'live-hands',owner])),'AgentsToZ Live Hands');
      connection.host=Promise.resolve(host);
      const caller=this.caller(connection);
      const status=await this.requestAccess(connection);
      const available=await this.scope.agentStatus(caller);
      const grant=available.grants.find(g=>g.scope.kind==='desktop'&&g.owner!=='person'&&!g.halted);
      if(status.state!=='granted'||!grant?.grant||!ready()){
        if(grant)this.scope.releaseAgentGrant(caller,grant.id);
        throw new LiveExternalInputBlocked('이 Mac의 컴퓨터 유즈 제어 상태를 확인하세요.');
      }
      const hold:LiveHandsHold={owner,connection,caller,grantId:grant.id,epoch:grant.epoch,secret:grant.grant,users:1,idleSince:this.now(),ending:false};
      this.liveHandsHolds.set(owner,hold);
      return hold;
    })();
    this.liveHandsOpening.set(owner,opening);
    try{return await opening;}finally{if(this.liveHandsOpening.get(owner)===opening)this.liveHandsOpening.delete(owner);}
  }
  /** A step is over. The grant stays for LIVE_HANDS_HOLD_MS, or ends now when the call stopped or ended. */
  private idleLiveHandsHold(hold:LiveHandsHold){
    hold.users=Math.max(0,hold.users-1);
    if(hold.users||this.liveHandsHolds.get(hold.owner)!==hold)return;
    hold.idleSince=this.now();
    if(hold.ending){this.releaseLiveHandsHold(hold);return;}
    this.scope.markIdleHold(hold.grantId,true);
    this.armLiveHandsHold(hold,LIVE_HANDS_HOLD_MS);
  }
  private armLiveHandsHold(hold:LiveHandsHold,ms:number){
    clearTimeout(hold.timer);
    hold.timer=setTimeout(()=>this.expireLiveHandsHolds(),Math.max(50,ms));hold.timer.unref?.();
  }
  private releaseLiveHandsHold(hold:LiveHandsHold){
    clearTimeout(hold.timer);
    if(this.liveHandsHolds.get(hold.owner)===hold)this.liveHandsHolds.delete(hold.owner);
    this.scope.markIdleHold(hold.grantId,false);
    try{this.scope.releaseAgentGrant(hold.caller,hold.grantId);}catch{}
  }
  /** Ends every idle hold whose time is up or whose grant Control or the person ended. Also run by each hold's timer. */
  expireLiveHandsHolds(){
    for(const hold of [...this.liveHandsHolds.values()]){
      if(hold.users)continue;
      if(!this.scope.grantHolders().some(g=>g.grantId===hold.grantId)){this.releaseLiveHandsHold(hold);continue;}
      // The AI asked the person something about this work: the Mac stays marked as the AI's while the question waits.
      if(this.handsSteps?.asking(hold.owner))hold.idleSince=this.now();
      const left=LIVE_HANDS_HOLD_MS-(this.now()-hold.idleSince);
      if(left<=0)this.releaseLiveHandsHold(hold);else this.armLiveHandsHold(hold,left);
    }
  }
  /** 「멈춰」 or the call's end: the hold ends as soon as no step of it runs. */
  endLiveHandsHold(owner:string){
    const hold=this.liveHandsHolds.get(owner);
    if(!hold)return;
    hold.ending=true;
    if(!hold.users)this.releaseLiveHandsHold(hold);
  }
  /** Another connection asks for access: an idle hold gives way at once, never one in a step or one the person holds. */
  private yieldLiveHandsHolds(requester:string){
    let yielded=false;
    for(const hold of [...this.liveHandsHolds.values()]){
      if(hold.users||hold.connection.id===requester||this.scope.grantHolders().some(g=>g.grantId===hold.grantId&&g.person))continue;
      this.releaseLiveHandsHold(hold);yielded=true;
    }
    return yielded;
  }
  async liveHandsApplicationInput(owner:string,bundleId:string,allowed:()=>boolean){
    bundleId=bundleId.toLowerCase();
    await this.scope.refreshCapability();
    this.standing=this.scope.knownStanding();
    const ready=()=>allowed()&&this.channel.available&&this.standingApprovesHelper();
    // Control holds no grant now (it restarted after an update, or ended it): an idle hold of this owner is gone there too.
    const kept=this.liveHandsHolds.get(owner);
    if(kept&&!kept.users&&this.scope.nativeHoldsNoGrant())this.releaseLiveHandsHold(kept);
    // Switched off by the person: say so, not 「check the app approval」, so the call's AI tells the truth (2026-12-20).
    if(allowed()&&!this.effectiveAccess().enabled)throw new LiveExternalInputBlocked(LIVE_HANDS_ACCESS_OFF);
    const control=await (async()=>{
      if(!ready())return this.openLiveApplicationControl(owner,bundleId,allowed,undefined,undefined,true);
      const host:ComputerCallerHost={state:'known',bundleIds:['com.intenet.agentstozbycs','com.portmanager.portmanager']};
      if(this.applicationTargetBlock(host,bundleId))throw new LiveExternalInputBlocked('이 앱의 화면 입력은 허용되지 않습니다.');
      // One whole-Mac grant for this owner across its steps and apps, so Control shows the bar and the outline throughout.
      const hold=await this.liveHandsHold(owner,ready,host);
      let released=false;
      const usable=()=>{if(released||!ready())throw new LiveExternalInputBlocked('이 Mac의 컴퓨터 유즈 권한이 바뀌었습니다.');};
      return {
        current:()=>!released&&ready()&&this.scope.handsGrantCurrent(hold.caller,hold.grantId,hold.epoch),
        request:(body:Record<string,unknown>)=>{
          usable();
          return this.scope.personAskedAgent(hold.caller,{...body,grant:hold.secret,epoch:hold.epoch});
        },
        observeWindows:()=>{
          usable();
          return this.scope.observeWindowList(hold.caller,hold.secret,hold.epoch,bundleId);
        },
        observePage:(find?:string)=>{
          usable();
          return this.scope.observePage(hold.caller,hold.secret,hold.epoch,bundleId,find);
        },
        release:()=>{if(!released){released=true;this.idleLiveHandsHold(hold);}},
      };
    })();

    return {
      current:control.current,
      observe:()=>control.request({operation:'scope-observe',elements:true,bundleId}),
      observeWindows:control.observeWindows,
      close:(observationId:string,ref:string,requestId:string)=>
        control.request({operation:'scope-act',action:'close',ref,requestId,observationId}),
      setValue:(observationId:string,ref:string,requestId:string,text:string)=>
        control.request({operation:'scope-act',action:'set-value',ref,requestId,text,observationId}),
      select:(observationId:string,ref:string,requestId:string,target:import('./liveHandsCommand').HandsSelectionTarget)=>
        control.request({operation:'scope-act',action:target.action,ref,requestId,observationId,
          ...(target.action==='choose'?{text:target.text}:{})}),
      press:(observationId:string,ref:string,requestId:string)=>
        control.request({operation:'scope-act',action:'press',ref,requestId,observationId}),
      read:control.observePage,
      act:(observationId:string,ref:string,action:string,requestId:string,text?:string)=>
        control.request({operation:'scope-act',action,ref,requestId,observationId,...(text===undefined?{}:{text})}),
      key:(observationId:string,applicationId:string,key:string,modifiers:string[],requestId:string)=>
        control.request({operation:'scope-key',observationId,applicationId,key,modifiers,requestId}),
      release:control.release,
    };
  }
  /** The CLI needs the same approved Orca app grant as other Live inputs. */
  async authorizeLiveOrcaChat(owner:string,allowed:()=>boolean){
    const control=await this.openLiveApplicationControl(owner,MANAGED_ORCA_BUNDLE,allowed);
    return {verify:control.verify,release:control.release};
  }
  private async openLiveCodexEffortControl(owner:string,requestId:string,allowed:()=>boolean):Promise<LiveEffortControl>{
    const control=await this.openLiveApplicationControl(owner,'com.openai.codex',allowed,undefined,requestId);
    return {release:control.release,request:async body=>{
      if(body.operation==='scope-status')return control.status();
      if(!['scope-observe','scope-click','scope-key','scope-receipt'].includes(body.operation))throw Error('대상 앱의 에포트 선택에 쓸 수 없는 입력입니다.');
      return control.request(body);
    }};
  }
  liveCodexEffortStatus(title:string,sessionId:string){
    if(this.platform!=='darwin'||!this.channel.available)throw Error('이 Mac의 서명된 Control 연결을 확인하세요.');
    return this.effort.liveCodexEffortStatus(title,sessionId);
  }
  canAutomaticallyConfigureDesktop(bundleId:string,conversation:string){
    return this.platform==='darwin'&&this.channel.available&&this.desktopEffortMode==='auto'
      &&this.effort.stopsState()==='ok'
      &&!this.effort.stoppedTargets().some(target=>target.bundleId===bundleId&&target.conversation===conversation);
  }
  private async liveCodexEffortAccess(owner:string,requestId:string,active:()=>boolean){
    const access=this.effectiveAccess();
    if(this.platform==='darwin'&&this.channel.available&&(!access.enabled||access.scope.kind==='desktop'))
      this.standing=await this.scope.standing();
    const standing=this.liveStandingAppAllowed();
    const enabled=()=>{
      if(!active()||!this.channel.available||this.desktopEffortMode!=='auto')return false;
      if(standing)return this.liveStandingAppAllowed();
      const access=this.effectiveAccess();
      return access.enabled&&access.scope.kind==='application'&&access.scope.application.bundleId==='com.openai.codex';
    };
    return enabled()?{enabled,openControl:standing?()=>this.openLiveCodexEffortControl(owner,requestId,enabled):undefined}:null;
  }
  /**
   * Whether the leader-side team runtime may hand a desktop app member's conversation to the effort helper
   * (src/teamDesktopEffort.ts): null when yes, else why not. Only the person's desktop mode Auto, a helper that could run
   * (Control, Computer Use on, OPS), a conversation nobody stopped by hand, and a grant that already covers that app — the
   * standing allowance (whole Mac, with or without single apps; 2026-12-13, as the host path) or the current application
   * scope on that very app. Nothing here asks for access.
   */
  teamDesktopEffortReadiness(bundleId:string,conversation:string):'unsupported'|'not-auto'|'helper-unavailable'|'stopped'|'no-grant'|null{
    if(this.platform!=='darwin')return 'unsupported';
    if(this.desktopEffortMode!=='auto'||!this.effort.automation().enabled)return 'not-auto';
    if(this.effortHelperReady())return 'helper-unavailable';
    if(!this.canAutomaticallyConfigureDesktop(bundleId,conversation))return 'stopped';
    const access=this.effectiveAccess();
    const granted=this.standingApprovesHelper()||access.enabled&&access.scope.kind==='application'&&access.scope.application.bundleId===bundleId;
    return granted?null:'no-grant';
  }
  queueTeamDesktopEffort(owner:string,input:{requestId:string;phase:'implementation';context:string;bundleId:string;conversation:string}){
    const why=this.teamDesktopEffortReadiness(input.bundleId,input.conversation);
    if(why)throw Error(why);
    return this.effort.queueTeamMemberBoundary('team:'+owner,input);
  }
  private yieldStandingGrant(requester:string){
    return this.scope.yieldIdle(requester,STANDING_IDLE_MS,owner=>!this.effort.hasUnsettledInput(owner));
  }
  private yieldFinishedEffortHelpers(requester:string){
    let yielded=false;
    for(const id of this.effort.idleHelpers())if(id!==requester&&this.scope.yieldIdleOf(id,FINISHED_HELPER_IDLE_MS))yielded=true;
    return yielded;
  }

  /** Slice 2 (src/computerUseEffortHostTrigger.ts): whether AgentsToZ should read the desktop apps' records for new requests
   *  at all — this Mac's desktop mode Auto and the switch on. Off, Recommend, or another platform: nothing is read. */
  hostDesktopEffortActive(){return this.desktopEffortAutoOn();}
  /**
   * Slice 2: a request the person sent in a desktop app conversation ended, and AgentsToZ classified it. Like a team member's
   * (teamDesktopEffortReadiness), nothing here asks for access: a grant must already cover that app. Everything that keeps
   * it from acting is recorded in the attention ledger under `host` (the panel's 「최근 멈춤·보류」) — except a conversation a
   * person stopped by hand, which the panel already lists. Returns what happened; throws only what the effort workflow threw
   * (already recorded there).
   */
  private readonly frontmostBundleId:()=>Promise<string|null>;
  async queueHostDesktopEffort(input:{requestId:string;bundleId:string;conversation:string;level:'low'|'medium'|'high';boost?:'xhigh'|'max'}):Promise<{state:'queued'|'skipped'|'held';reason?:string;result?:Record<string,any>}>{
    if(!this.hostDesktopEffortActive())return {state:'skipped',reason:'not-auto'};
    // Review 2026-12-13 #6: Control's standing allowance may have been turned on since it was last read (an AI's boundary
    // reads it first too); without this every host turn said 「컴퓨터 유즈 꺼짐」 until some AI happened to ask.
    await this.refreshStanding().catch(()=>{});
    if(!this.hostDesktopEffortActive())return {state:'skipped',reason:'not-auto'};
    const note=(code:EffortAttentionCode)=>{this.effort.noteAttention({code,source:'host',bundleId:input.bundleId,conversation:input.conversation,phase:'implementation'});return {state:'held' as const,reason:code};};
    const block=this.effortBlock();if(block)return note(block.code);
    const helper=this.effort.helperUnavailable();if(helper&&!this.effort.paseoNativeAllowed(input.bundleId))return note(effortRefusalCodeOf(helper));
    if(this.effort.stopsState()==='unreadable')return note('stops-unreadable');
    if(!this.canAutomaticallyConfigureDesktop(input.bundleId,input.conversation))return {state:'skipped',reason:'stopped'};
    const access=this.effectiveAccess();
    // 2026-12-13 (v4322 real run): the gate was liveStandingAppAllowed — a standing allowance that also covers single apps.
    // A standing allowance turned on before 2026-11-14 advertises the whole Mac only (standingScopes ["desktop"]), so every
    // host turn on such a Mac was held 「앱 상시 허용 없음」 and no helper ever got a job, although Control approves the
    // helper's own request-access by itself with that allowance too (the AI-boundary helper jobs of 2026-12-12 did exactly
    // that). Either kind of standing allowance, not paused, approves without asking the person.
    const granted=this.standingApprovesHelper()||access.enabled&&access.scope.kind==='application'&&access.scope.application.bundleId===input.bundleId;
    if(!granted&&!this.effort.paseoNativeAllowed(input.bundleId))return note('host-access-needed');
    const front=await this.frontmostBundleId().catch(()=>null);
    const result=this.effort.queueHostBoundary({...input,...(front?{targetFront:front===input.bundleId}:{})});
    return {state:result.helperJob&&!result.skipped?'queued':'skipped',...(typeof result.skipped==='string'?{reason:result.skipped}:{}),result};
  }
  async queueLiveCodexEffort(owner:string,title:string,sessionId:string,requestId:string,level:'low'|'medium'|'high',active:()=>boolean){
    const access=await this.liveCodexEffortAccess(owner,requestId,active);
    if(!access)throw Error('이 Mac에서 대상 앱의 에포트 자동 조절과 Control 허용을 확인하세요.');
    return this.effort.queueLiveCodexEffort('live:'+owner,requestId,title,sessionId,level,access.enabled,access.openControl);
  }
  async queueLiveCodexAutomatic(owner:string,title:string,sessionId:string,requestId:string,task:string,active:()=>boolean){
    const access=await this.liveCodexEffortAccess(owner,requestId,active);
    if(!access)return null;
    return this.effort.queueLiveCodexAutomatic('live:'+owner,requestId,title,sessionId,task,access.enabled,access.openControl);
  }
  /** Preconditions of the effort workflow, from state this runtime already holds. `grantedConnections`: this Mac's AI
   *  connections that hold an open Computer Use grant (a person's own hold excluded). */
  /** The effort helper pool (src/computerUseEffortHelperPool.ts): self-app boundaries become its jobs, and the person's
   *  effort switch starts (on) or closes (off) its Workrooms. */
  private effortHelperSwitched?:(enabled:boolean)=>void;
  setEffortHelper(helper:EffortHelperDispatcher&{unavailable():string|null;ensure():Promise<unknown>;stop():Promise<void>;status():unknown}){
    this.effort.setHelper(helper);this.effortHelperStatus=()=>helper.status();
    this.effortHelperSwitched=enabled=>{void (enabled?this.refreshStanding().catch(()=>{}).then(()=>helper.ensure()):helper.stop()).catch(()=>{});};
  }
  private effortHelperStatus?:()=>unknown;
  /** Null when a helper could change a desktop app's effort on this Mac; else what is missing, for the asking AI. */
  /**
   * After an app restart Computer Use is on through the person's standing allowance, which this runtime learns only from a
   * Control read (an AI's status). Before anyone asked, it looked off: v2850 logged «컴퓨터 유즈가 꺼져 있어» for helpers
   * that the person had allowed. Reads Control once when access looks off; never turns anything on.
   */
  async refreshStanding(){
    if(this.platform==='darwin'&&this.channel.available&&!this.accessUnreadable&&!this.effectiveAccess().enabled)this.standing=await this.scope.standing();
  }
  effortHelperReady():string|null{return this.effortBlock()?.message??null;}
  /**
   * The first thing that keeps the desktop effort workflow from acting on this Mac, or null. `restart-required` (the Main link
   * closed — an app update, an unknown answer — and only reopening the app makes it again, C21) comes before 「Control이
   * 연결되지 않아」, whose advice (check Control) does not help then.
   */
  private effortBlock():{code:EffortAttentionCode;message:string}|null{
    const r=this.effortReadiness();
    if(r.platform!=='supported')return {code:'unsupported',message:EFFORT_UNSUPPORTED_TEXT};
    if(!this.effort.automation().enabled)return {code:'switch-off',message:EFFORT_SWITCH_OFF};
    if(r.restartRequired)return {code:'restart-required',message:EFFORT_RESTART_REQUIRED_TEXT};
    if(r.control!=='available')return {code:'control-unavailable',message:EFFORT_CONTROL_UNAVAILABLE_TEXT};
    if(r.access!=='on')return {code:'access-off',message:EFFORT_ACCESS_OFF_TEXT};
    return null;
  }
  private effortReadiness(){
    const local=new Set([...this.connections.values()].filter(c=>!c.remote).map(c=>c.id));
    const granted=new Set(this.scope.grantHolders().filter(g=>!g.person&&local.has(g.sessionId)).map(g=>g.sessionId));
    return {platform:this.platform==='darwin'?'supported':'unsupported',control:this.channel.available?'available':'unavailable',
      restartRequired:this.startedAvailable&&!this.channel.available,
      access:this.effectiveAccess().enabled?'on':'off',grantedConnections:granted.size} as const;
  }
  /** The readiness the asking AI reads (status and every refusal): no connection counts, and the helper pool's own word. */
  private aiEffortReadiness(){
    const r=this.effortReadiness(),block=this.effortBlock(),helper=this.effort.helperUnavailable();
    return {control:r.control,access:r.access,restartRequired:r.restartRequired,helper:helper?'unavailable' as const:'ready' as const,
      ...(block?{blocked:block.code}:helper?{helperBlocked:effortRefusalCodeOf(helper)}:{})};
  }
  /** Desktop effort auto is on here and would act if it could (the reopen banner, src/mainLinkRestartNotice.ts). */
  desktopEffortAutoOn(){return this.platform==='darwin'&&this.desktopEffortMode==='auto'&&this.effort.automation().enabled;}
  /** A refusal or hold seen outside the desktop workflow, for the same ledger (a community Workroom's effort policy). */
  noteEffortAttention(input:{code:EffortAttentionCode;source:EffortAttentionSource;bundleId?:string;app?:string;conversation?:string}){this.effort.noteAttention(input);}
  async manage(body:unknown){
    if(!plain(body)||typeof body.operation!=='string')throw Error('컴퓨터 유즈 관리 요청을 확인하세요.');this.reap();
    switch(body.operation){
      case 'effort-status':
        if(!exact(body,['operation']))throw Error('에포트 상태 요청을 확인하세요.');
        // `readiness`: the switch being on is not the same as working. The panel names the one missing precondition (this
        // device has no Computer Use, Control is not linked, Computer Use is off) instead of a plain 「켜짐」. Read from what this
        // runtime already holds — no Control round trip, and nothing here turns Computer Use on.
        // `readiness.restartRequired` and `blocked` name what keeps it from acting (the launch settings' chip, the panel's
        // advice); `attention`: the latest refusals and holds (src/computerUseEffortAttention.ts), never a request's text.
        return {success:true,mode:this.desktopEffortMode,automatic:this.effort.automation(),setting:{source:this.effortSource,stops:this.effort.stopsState()},
          readiness:{...this.effortReadiness(),...((block=>block?{blocked:block.code}:{})(this.effortBlock())),helper:this.effort.helperUnavailable()?'unavailable':'ready'},
          attention:this.effort.attention(),
          policies:this.effort.list(),stoppedTargets:this.effort.managementStops(),helperJobs:this.effort.helperJobs(),helpers:this.effortHelperStatus?.()??null,connections:[...this.connections.values()].filter(c=>!c.remote).map(c=>({id:c.id,code:c.code,label:c.label}))};
      case 'effort-resume':{
        if(!exact(body,['operation','stopId','expectedRevision'])||typeof body.stopId!=='string'||!/^[0-9a-f]{32}$/.test(body.stopId)
          ||!Number.isSafeInteger(body.expectedRevision))throw Error('재개할 대화 정보를 확인하세요.');
        if(this.platform!=='darwin'||this.desktopEffortMode!=='auto')throw Error('이 기기의 앱 에포트 자동 조절 상태를 확인하세요.');
        return {success:true,...this.effort.resumeStoppedTarget(body.stopId,body.expectedRevision)};
      }
      case 'effort-switch':{
        // The person's one switch for every connection. Off ends the effort policies only: the connections' Computer
        // Use grants belong to Computer Use and its own switch, and one switch never turns another feature off.
        const mode=exact(body,['operation','mode','expectedRevision'])&&isDesktopEffortMode(body.mode)?body.mode
          :exact(body,['operation','enabled','expectedRevision'])&&typeof body.enabled==='boolean'?(body.enabled?'auto':'off'):null;
        if(!mode||!Number.isSafeInteger(body.expectedRevision))throw Error('자동 조절 켜기·끄기 요청을 확인하세요.');
        if(body.expectedRevision!==this.effort.automation().revision)throw Error('설정이 바뀌었습니다. 현재 상태를 다시 읽으세요.');
        const enabled=mode==='auto';
        let saved=true;
        try {
          if(this.effortSwitch?.writeMode)this.effortSwitch.writeMode(mode);
          else this.effortSwitch?.write(enabled);
        }catch{saved=false;}
        if(!saved&&enabled)throw Error('설정을 저장하지 못해 켜지 않았습니다.');
        const before=this.effort.automation().enabled;
        const automatic=this.effort.setAutomatic(enabled,mode!==this.desktopEffortMode);
        this.desktopEffortMode=mode;
        if(before!==automatic.enabled)this.effortHelperSwitched?.(automatic.enabled);
        if(saved&&this.effortSwitch)this.effortSource='saved';
        if(!saved)throw Error('지금은 껐지만 설정을 저장하지 못했습니다. 앱을 다시 시작하면 다시 켜질 수 있습니다.');
        return {success:true,mode,automatic,policies:this.effort.list()};
      }
      case 'status':{
        if(!exact(body,['operation']))throw Error('상태 요청을 확인하세요.');
        // Read beside the Control status, not after it: the reader answers from its cache or gives up within seconds.
        const community=this.communityRegistration?.().catch(():ComputerUseCommunityRegistration=>({state:'unknown'}));
        if(this.receiveAuthorization)try{await this.refreshReception();}catch{}await this.syncApprovals();
        let native:Record<string,any>;try{native=await this.channel.request({operation:'status'});this.rememberNativeStatus(native);}catch{native={success:false,code:'helper-unavailable'};this.nativeStatus=undefined;}
        const scoped=await this.scope.managementStatus();
        // The last Control status read (the panel's capability check, an AI's status or request): no extra round trip here.
        this.standing=this.scope.knownStanding();const link=this.link();
        return {success:true,native,access:this.publicAccess(),available:this.channel.available,restartRequired:this.startedAvailable&&!this.channel.available,connections:[...this.connections.values()].map(c=>({id:c.id,code:c.code,label:c.label,scope:c.remote?'remote-connection':'mcp-connection',expiresAt:c.until,
            // A remote row: which device (its own name, 4-character code) and which of its connections (the tag 「끊기」 blocks).
            ...(c.remote?{remote:{deviceId:c.remote.deviceId,deviceName:c.remote.deviceName,deviceCode:c.remote.deviceCode,connection:c.remote.instance}}:{})})),
          grants:this.host.list(),pending:[...this.pending.values()].map(p=>({approvalId:p.request.approvalId,connectionId:p.connection.id,label:p.label,target:p.request.target,expiresAt:p.request.expiresAt})),recovery:this.recovery.pending(),scoped,
          remote:this.remoteSummary(),
          ...(community?{community:await community}:{}),
          // 「이 Mac의 AI가 다른 Mac을 사용 중」: only when the sidecar gives the link (an older host shows nothing).
          ...(link?{outgoing:outgoingSessions(link)}:{})};
      }
      case 'scope-remote-outgoing-close':{
        // The panel's 「끊기」 for this Mac's own AIs on another Mac: their sessions end (a best-effort sealed disconnect);
        // the next call of such an AI says hello again. Management route only — an AI cannot reach it.
        if(!exact(body,['operation','deviceId'])||typeof body.deviceId!=='string'||!DEVICE_ID.test(body.deviceId.toLowerCase()))throw Error('끊을 기기를 확인하세요.');
        const link=this.link();if(!link)throw Error('다른 Mac 연결 정보를 읽지 못했습니다. 상태를 다시 확인하세요.');
        return {success:true,closed:link.closeDevice(body.deviceId.toLowerCase())};
      }
      case 'scope-request-approval':{
        if(!exact(body,['operation','connectionId','scope','label']))throw Error('허용할 AI 연결과 범위를 선택하세요.');
        const c=[...this.connections.values()].find(c=>c.id===body.connectionId);if(!c)throw Error('해당 AI 연결이 끝났습니다. AI에서 상태를 다시 확인하세요.');
        if(c.remote)throw computerUseRemoteRefusal('REMOTE_OPERATION_REFUSED');
        if(typeof body.label!=='string'||!body.label.trim()||body.label.length>100||/[\u0000-\u001f\u007f]/.test(body.label))throw Error('맡길 작업 이름을 확인하세요.');
        return this.scope.requestApproval(this.caller(c),c.id,body.scope,('연결 '+c.code+' / '+body.label.trim()).slice(0,100));
      }
      case 'scope-access-set':{
        // Off also ends Control's standing allowance: the person's off means no AI asks or acts without them again.
        if(exact(body,['operation','enabled'])&&body.enabled===false){
          this.turnAccessOff();this.scope.clearApplicationClaims();
          try{this.saveAccess(false);}finally{await this.scope.standingOff();this.standing=await this.scope.standing();}
          return {success:true,access:this.publicAccess()};
        }
        if(!exact(body,['operation','enabled','scope'])||body.enabled!==true)throw Error('컴퓨터 유즈 켜기 요청을 확인하세요.');
        const scope=parseComputerUseScope(body.scope);
        if(scope.kind==='application'&&protectedScopeBundle(scope.application.bundleId))throw Error('이 앱은 컴퓨터 유즈 대상이 될 수 없습니다.');
        // A different scope first ends what the old one allowed, so no grant outlives the scope the person now sees.
        if(this.access.enabled&&sameComputerUseScope(this.access.scope,scope))return {success:true,access:this.publicAccess()};
        if(this.access.enabled)this.turnAccessOff();
        this.saveAccess(scope.kind==='desktop');
        // An application scope is for this Mac's own AIs only (D6): what another Mac's AI holds under the standing allowance ends.
        if(scope.kind==='application')for(const c of this.connections.values())if(c.remote)this.scope.endSession(c.id);
        this.accessAsked.clear();this.access={enabled:true,scope};return {success:true,access:this.publicAccess()};
      }
      case 'scope-remote-set':return this.setRemote(body);
      // The person's Hands allow list (src/handsAllowList.ts). Management route only: no AI tool or agent route reaches these, and
      // an entry is made only from a press the person said yes to in the call (HandsAgent.confirmations), never from free text.
      case 'hands-allow-status':{
        if(!exact(body,['operation']))throw Error('상태 요청을 확인하세요.');
        const store=this.handsAllowList,read=store?(()=>{try{return store.read();}catch{return {entries:[],unreadable:true};}})():{entries:[],unreadable:false};
        return {success:true,available:!!store&&!!this.handsSteps,unreadable:read.unreadable,entries:read.entries,days:HANDS_ALLOW_DAYS,defaultDays:HANDS_ALLOW_DEFAULT_DAYS,
          confirmations:this.handsSteps?.confirmations()??[],skips:(this.handsSteps?.skips()??[]).slice(0,20)};
      }
      case 'hands-allow-add':{
        if(!exact(body,['operation','confirmationId','days'])||typeof body.confirmationId!=='string'||!(body.days===null||(HANDS_ALLOW_DAYS as readonly unknown[]).includes(body.days)))throw Error('다시 묻지 않을 버튼과 기간을 확인하세요.');
        const store=this.handsAllowList,press=this.handsSteps?.confirmations().find(c=>c.id===body.confirmationId);
        if(!store)throw Error('이 기기에서는 쓸 수 없습니다.');
        if(!press)throw Error('그 확인은 한 시간이 지났거나 없습니다. 다시 허락한 뒤 고르세요.');
        return {success:true,entry:addHandsAllowEntry(store,press,body.days as number|null,this.now())};
      }
      case 'hands-allow-remove':{
        if(!exact(body,['operation','id'])||typeof body.id!=='string')throw Error('지울 항목을 확인하세요.');
        if(!this.handsAllowList)throw Error('이 기기에서는 쓸 수 없습니다.');
        return {success:true,removed:removeHandsAllowEntry(this.handsAllowList,body.id)};
      }
      case 'scope-status':{
        if(!exact(body,['operation']))throw Error('상태 요청을 확인하세요.');const scoped=await this.scope.refreshCapability();this.standing=this.scope.knownStanding();
        return {success:true,scoped,access:this.publicAccess()};}
      case 'scope-application-take-back':
      case 'scope-application-release':
        if(!exact(body,['operation','id'])||typeof body.id!=='string')throw Error('점유 중인 앱을 확인하세요.');
        return this.scope.releaseApplication(body.id,body.operation==='scope-application-take-back');
      case 'scope-revoke':
        if(!exact(body,['operation','id'])||typeof body.id!=='string')throw Error('종료할 범위 허용을 확인하세요.');return this.scope.revoke(body.id);
      case 'scope-review-recovery':
        if(!exact(body,['operation','id','confirmed'])||body.confirmed!==true||typeof body.id!=='string')throw Error('현재 상태를 직접 확인한 뒤 검토를 완료하세요.');return {success:true,reviewed:this.recovery.reviewScope(body.id)};
      case 'request-approval':{
        if(!exact(body,['operation','connectionId','target','label']))throw Error('허용할 AI 연결과 창을 선택하세요.');
        const c=[...this.connections.values()].find(c=>c.id===body.connectionId);if(!c)throw Error('해당 AI 연결이 끝났습니다. AI에서 상태를 다시 확인하세요.');
        if(c.remote)throw computerUseRemoteRefusal('REMOTE_OPERATION_REFUSED');
        if(!this.channel.available)throw Error('서명된 컴퓨터 유즈 도우미 연결을 준비하세요.');
        const caller=this.caller(c);
        if(typeof body.label!=='string'||!body.label.trim()||body.label.length>100||/[\u0000-\u001f\u007f]/.test(body.label))throw Error('맡길 작업 이름을 확인하세요.');
        // The client-supplied display name never becomes a native confirmation code or approval label.
        const label=('연결 '+c.code+' / '+body.label.trim()).slice(0,100);
        const target=parseComputerTarget(body.target);
        return this.requestWindowApproval(c,caller,target,label);
      }
      case 'revoke':
        if(!exact(body,['operation','id'])||typeof body.id!=='string')throw Error('종료할 허용을 확인하세요.');return this.host.revoke(body.id);
      case 'disconnect':{
        if(!exact(body,['operation','connectionId']))throw Error('종료할 AI 연결을 확인하세요.');
        for(const[key,c]of this.connections)if(c.id===body.connectionId){this.connections.delete(key);this.end(c);}return {success:true};
      }
      case 'review-recovery':
        if(!exact(body,['operation','id','confirmed'])||body.confirmed!==true||typeof body.id!=='string')throw Error('앱의 현재 상태를 직접 확인한 뒤 검토를 완료하세요.');
        return {success:true,reviewed:this.recovery.review(body.id)};
      default:throw Error('지원하지 않는 컴퓨터 유즈 관리 요청입니다.');
    }
  }
  dispose(){if(this.disposed)return;this.disposed=true;for(const hold of this.liveHandsHolds.values())clearTimeout(hold.timer);this.liveHandsHolds.clear();for(const c of this.connections.values())this.end(c);this.connections.clear();this.host.dispose();this.scope.dispose();this.pending.clear();this.publicKey=undefined;this.channel.dispose();}
}
