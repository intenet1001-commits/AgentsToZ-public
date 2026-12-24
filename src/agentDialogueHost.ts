import {createHash,createHmac,randomUUID} from 'node:crypto';
import {constants,openSync,renameSync,writeFileSync,closeSync,fsyncSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {createProductionPromptGuideKeyProvider,promptGuideDirectory,readPromptGuideFile,syncPromptGuideDirectory} from './promptGuideKeyProvider';
import {describeAgentDialogueRpcError} from './agentDialogueDatabaseState';
import {ceoProfileReference, type UserProfileCommunityOperation} from './userProfileHost';
import {parseAgentDialogueRequest,type AgentDialogueRequest,type AgentDialogueTarget} from './agentDialogueContract';
import {communityDeviceRef,communityDeviceRows,type CommunityDevicePlatform} from './communityDeviceRef';
import {parseHallReportSchedule} from './hallReportSchedule';
import {withAgentDialoguePairingStates} from './agentDialoguePairingRows';
import {COMMUNITY_CONTROL_ACTIVE_WINDOW_MS} from './agentDialogueControl';
import {COMMUNITY_CONTROL_EXECUTE_TIMEOUT_MESSAGE,COMMUNITY_CONTROL_RESPONSE_TOO_LARGE_MESSAGE} from './opsRequestProtocol';
import type {AgentDialogueControlTransport,CommunityControlOperation} from './authenticatedCommunityTransport';
import {COMMUNITY_CONTROL_FALLBACK_TEXT,COMMUNITY_CONTROL_IDENTITY_TEXT,COMMUNITY_CONTROL_PEER_TEXT,communityControlFailureText,communityFailureVariant} from './communityControlFailure';
import type {CommunityControlTextVariant} from './communityControlFailureText';
import {windowsOpsPeerReasonFromError,type WindowsOpsPeerReason} from './windowsOpsReceiver';

export interface AgentDialogueLocalTarget {kind:'ops'|'project';portId?:string;displayName:string;memoryId?:string|null}
export interface AgentDialogueHostDependencies {
  appDataDir:string;
  identity():{profileId:string;deviceId:string};
  resolveTarget(target:AgentDialogueTarget):Promise<AgentDialogueLocalTarget>;
  rpc(operation:string,profileId:string,deviceId:string,secret:string,args:Record<string,unknown>):Promise<Record<string,any>>;
  /** Isolated tests may supply a key; production always uses the OS protected store. */
  secret?(profileId:string,deviceId:string,allowCreate:boolean):Promise<string>;
  /**
   * IDs still in this device's project registration. A project endpoint whose ID is gone is
   * retired. Throw when the registration cannot be read: nothing is retired on doubt. Not the
   * resolvable-project list, which also drops a project whose folder is merely unreachable.
   */
  registeredProjectIds?():Promise<ReadonlySet<string>>;
  now?:()=>number;
  /** Best-effort, read-only Viewer discovery. This never authorizes enrollment or a screen session. */
  communityDirectory?:(snapshot:{inside:boolean;devices:AgentDialogueControlDevice[]})=>void;
  /** Tests only: a shorter safety net for detached control rows (production: CONTROL_DETACHED_DEADLINE_MS). */
  controlDetachedDeadlineMs?:number;
  /** Explicit transport selection. A failed authenticated Cloudflare request never falls back to the database mailbox. */
  controlTransport?:AgentDialogueControlTransport;
  /** Trusted local Teams receiver. The generic OPS/workroom executor never handles a Teams transport packet. */
  trustedTeamsDispatcher?:AgentDialogueControlExecutor;
  /** This device's OS, published with its endpoints and heartbeats so other devices can tell a Windows PC from a Mac. */
  platform?:CommunityDevicePlatform;
  /**
   * The seat a community device sits in, as its number only (「3호」), for log lines (2026-12-06, F2): a 「control-open
   * COMMUNITY_PEER_OFFLINE」 line could not say which Mac was unreachable. Never an alias, name or ID; null when unseated.
   */
  seatOf?:(deviceId:string)=>string|null;
}
interface EnabledEndpoint {kind:'ops'|'project';portId?:string;incarnationId:string;endpointId:string;displayName:string}
/** Another community device this Mac can drive. Display only; every request is re-checked by the database. */
export interface AgentDialogueControlDevice {endpointId:string;deviceId:string;displayName:string;kind:'ops'|'project';lastSeenAt:string|null;
  platform?:CommunityDevicePlatform|null;opsReceiveReady?:true;windowsAgentReady?:true}
export type AgentDialoguePeerRouteEvidence = 'recent-response' | 'recent-unreachable';
/** At most this many Windows PCs keep a reason at once (a community is far smaller); the oldest is dropped first. */
const WINDOWS_OPS_BLOCKED_MAX=256;
/** A refused mailbox read's code as `controlAgentInboxRefusal` keeps it: an upper-snake code only, anything else null. */
const inboxRefusalCode=(reason:unknown)=>{
  const code=reason&&typeof reason==='object'?(reason as {code?:unknown}).code:undefined;
  return typeof code==='string'&&/^[A-Z][A-Z0-9_]{0,63}$/.test(code)?code:null;
};
const PEER_ROUTE_EVIDENCE_MS = 2 * 60_000;
const PEER_ROUTE_EVIDENCE_LIMIT = 64;
type PeerRouteObservation = {
  profileId: string; sourceDeviceId: string; sourceEndpointId: string; targetDeviceId: string;
  attempt: number; observedAt: number; state: AgentDialoguePeerRouteEvidence;
};
/** Below the Tauri proxy's 30-second read timeout for the control route, with room to answer. */
export const AGENT_DIALOGUE_CONTROL_TIMEOUT_MS=20_000;
/**
 * 휴대폰이 거친 전달에는 더 짧은 마감을 준다. 휴대폰 릴레이는 요청을 **하나씩** 처리하므로, 답하지
 * 않는 Mac을 20초씩 기다리면 그 동안 화면의 배경 조회가 전부 뒤에 줄을 서다 32개 상한에 걸려
 * 「대기 중인 원격 입력이 많습니다」로 바뀐다 — 실제 원인(그 Mac이 답하지 않음)이 가려진다
 * (2026-10-05 아이폰 17 실기). 깨어 있는 Mac은 유휴 폴링 3초 + 왕복이라 8초로 충분하다.
 */
export const AGENT_DIALOGUE_CONTROL_MOBILE_TIMEOUT_MS=8_000;
/** 전달 대상 조회를 묶어 두는 시간. 짧게 — 기기가 나가면 다음 요청에서 다시 조회한다. */
export const FORWARD_TARGET_CACHE_MS=10_000;
/** 파생 비밀 메모 수명. 짧게 — 프로필·기기가 바뀌면 `load`·`disable`에서 함께 비운다. */
export const SECRET_CACHE_MS=30_000;
/** 다른 기기가 보낸 요청 하나의 실행 마감. 휴대폰 마감(8초)보다 길지만 폴을 영구히 잡지는 못한다. */
export const CONTROL_EXECUTE_DEADLINE_MS=25_000;
/** 한 번의 우편함 폴이 쓸 수 있는 전체 시간. 남은 건은 다음 폴로 넘긴다. */
export const CONTROL_POLL_BUDGET_MS=60_000;
/**
 * A detached control row (see `controlPoll`) that its executor has not answered by then is answered with the execution
 * deadline sentence, so the row stops counting against its sender's 64 open rows. The executor's own deadline is shorter
 * (computer use answers within 15 s), so this is only a safety net.
 */
export const CONTROL_DETACHED_DEADLINE_MS=CONTROL_EXECUTE_DEADLINE_MS;
/**
 * When an executor's `controlRespond` could not write its answer and no safety net is armed for the row any more (it was
 * answered before the poll marked it detached, or the net already fired), the net is armed again this soon.
 */
export const CONTROL_DETACHED_RETRY_MS=1_000;
/** Mutations stay ordered by the Teams receiver, while the community inbox remains available. */
const TEAMS_CONTROL_PENDING_LIMIT=8;
/**
 * What an executor returns from `controlPoll` for a row it took over: the poll neither waits for it nor answers it, and
 * the executor answers later with `controlRespond`. Only rows the poll's `detach` predicate accepts may be detached.
 */
export const AGENT_DIALOGUE_CONTROL_DETACHED:unique symbol=Symbol('agent-dialogue-control-detached');
export type AgentDialogueControlExecutor=(request:Record<string,unknown>,from:{deviceId:string;name:string;endpointId?:string},controlId:string)
  =>Promise<Record<string,unknown>|typeof AGENT_DIALOGUE_CONTROL_DETACHED>;
/** The row the database confirmed for a `controlCall`: which local endpoint sent it, and the device it was addressed to. */
export interface AgentDialogueControlSent {controlId:string;sourceEndpointId:string;targetDeviceId:string|null}
export interface AgentDialogueControlCallOptions {
  /** Host-only route selection by an existing trusted Teams caller. Never inferred from a remote request body. */
  transportPurpose?:'agent'|'teams';
  /** Verify the selected device against the authenticated endpoint before storing or sending the request. */
  expectedTargetDeviceId?:string;
  /**
   * Called once, as soon as the database confirmed the row and before waiting for its answer. From then on any failure
   * leaves the outcome open: the other Mac may take and run the row.
   */
  onSent?(sent:AgentDialogueControlSent):void;
  /**
   * Send only from this local endpoint. When this Mac's community endpoint is another one now, nothing is sent:
   * AGENT_DIALOGUE_CONTROL_SOURCE_CHANGED. A sender that pinned an endpoint collects late answers only through it.
   */
  sourceEndpointId?:string;
}
/** One `control-result` read for rows sent from a pinned endpoint: answers (each read once — the database deletes it), and rows not answered yet. */
export interface AgentDialogueControlResults {results:{controlId:string;response:Record<string,unknown>|null}[];waiting:string[]}
/** A community notice (`observation`) is posted once per requestId; the memo is bounded. */
const COMMUNITY_NOTICE_MEMO=512;
const COMMUNITY_NOTICE_ID=/^[A-Za-z0-9_-]{8,160}$/;
/** Display-only facts about the MCP connection asking; never used for authorization. */
export interface AgentDialogueRequester {client?:string|null}
interface PendingGrant {id:string;instanceId:string;endpointId:string;roomId?:string;requestHash:string;summary:string;expiresAt:number;request:AgentDialogueRequest;
  requestedAt:number;client:string|null;connection:string}
interface ActiveGrant {instanceId:string;endpointId:string;roomId:string;expiresAt:number;hardExpiresAt:number}
interface PendingRevocation {endpointId:string;profileId:string;deviceId:string}
/** A room grant idles out after 30 minutes but every use renews it, so an agent waiting on a slow
 *  peer is not asked again; it never outlives the room's own 24-hour lifetime. */
const GRANT_IDLE_TTL=30*60_000;
const GRANT_MAX_TTL=24*60*60_000;
const APPROVAL_TTL=5*60_000;
/**
 * What the AI is handed with `approvalRequired`. A bare pendingId left it saying only «approve in the
 * app»: the person could not find the window, the request lapsed after five minutes, and the 1호
 * pairing stayed `waiting-me` for hours (2026-11-06). Name the app's own labels and the re-send step.
 */
export const AGENT_DIALOGUE_APPROVAL_PLACE='「도구 및 설정」 → AI 대화·도구 → 「커뮤니티 입장·승인」 창 맨 위 「승인 대기」(화면 오른쪽 위 「커뮤니티 승인 요청」 알림을 눌러도 열립니다)';
export function agentDialogueApprovalMessage(operation:string):string{
  const base=`이 요청은 사람이 앱에서 허용해야 실행됩니다. ${AGENT_DIALOGUE_APPROVAL_PLACE}에서 허용하도록 안내하세요. 5분 안에 허용하지 않으면 요청이 사라집니다. 허용한 뒤 5분 안에 같은 요청을 같은 requestId로 한 번 더 보내면 실행됩니다.`;
  if(operation==='pair')return `${base} 30일 연결은 같은 창의 「1:1 연결 · 30일」에서 상대 옆 「수락하기」(상대가 아직 요청하지 않았으면 「30일 연결」)를 눌러도 됩니다. 그 방법은 시간 제한이 없고 다시 보낼 필요도 없습니다.`;
  if(operation==='pair-revoke')return `${base} 같은 창의 「1:1 연결 · 30일」에서 상대 옆 「연결 해지」를 눌러도 됩니다.`;
  return base;
}
/** 유지 틱의 heartbeat 동시 발송 수. 직렬이면 공개 수만큼 줄 서고, 전부 동시면 릴레이를 때린다. */
const MAINTENANCE_HEARTBEAT_CONCURRENCY=6;
/** A cold Mac can publish many endpoints. Bound the parallel membership probes. */
const COMMUNITY_STATUS_CONCURRENCY=6;
const PAIRED_PEERS_TTL=60_000;
type CommunityMembership={roomId:string|null;inside:boolean;expiresAt:number};
const AUTO_JOIN_PER_TICK=8;
const CLIENT_LABEL_MAX=40;
/** The MCP client's self-reported name is untrusted: keep plain printable text only. */
export function agentDialogueClientLabel(value:unknown):string|null{
  if(typeof value!=='string')return null;
  const text=value.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g,'').trim();
  return text?text.slice(0,CLIENT_LABEL_MAX):null;
}
/** Two requests from different MCP connections must look different, without exposing the private instance id. */
const connectionTag=(instanceId:string)=>createHash('sha256').update(`agent-dialogue-connection\0${instanceId}`).digest('hex').slice(0,6);
const FILE_NAME='agent-dialogue-endpoints.v1.json';
const instancePattern=/^[0-9a-f]{64}$/;
const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const key=(target:AgentDialogueTarget)=>'target'in target?'ops':`project:${target.portId}`;
const roomGrantKey=(instanceId:string,endpointId:string,roomId:string)=>`${instanceId}:${endpointId}:${roomId}`;
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** How many of the newest room events a freshly opened community screen starts with. */
const COMMUNITY_FIRST_READ_TAIL=5; // = one phone payload (REMOTE_COMMUNITY_MESSAGE_LIMIT), so the newest line is in the first answer
/**
 * A Mac screen may ask for a longer first read (`firstReadTail`), at most one Mac payload (LOCAL_COMMUNITY_MESSAGE_LIMIT).
 * The read RPC returns 7 events a call, so such a read takes a few calls, once, when the screen opens (2026-11-08:
 * 「아젠투지 대화」's 전체방 opened on its last 5 lines).
 */
export const COMMUNITY_FIRST_READ_TAIL_MAX=40;
const COMMUNITY_READ_PAGE=7;
/**
 * `delivery` says whether a control request reached the other device: `not-sent` is proven (the authenticated transport
 * refused before writing its row), `unknown` means it may have run. Absent means the caller cannot tell, which is unknown.
 */
export type AgentDialogueControlDelivery='not-sent'|'unknown';
/** controlCall's refusal when the other Mac could not be reached at all: nothing was sent, so the same request may be sent again. */
export const AGENT_DIALOGUE_CONTROL_UNREACHED_TEXT='상대 기기와 커뮤니티 연결을 맺지 못해 요청을 보내지 않았습니다. 상대 기기에서 AgentsToZ가 켜져 있고 커뮤니티에 연결돼 있는지 확인하세요.';
export type CommunitySeatOperation='read'|'seat-create'|'seat-assign'|'seat-vacate'|'seat-remove'|'seat-alias'|'senior-candidates'|'lease-renew'|'lease-release';
export class AgentDialogueHostError extends Error {
  constructor(readonly code:string,message:string,readonly status=409,readonly delivery?:AgentDialogueControlDelivery){super(message);this.name='AgentDialogueHostError';}
}
/**
 * One line per operation, code and target every 10 minutes: the inbox poll runs every few seconds and would flood the log.
 * `target` (2026-12-06, F2) is the other device's seat number (「3호」) when it has one, so two unreachable Macs are two
 * lines and a line says which one. Absent for this Mac's own inbox and for a device without a known seat.
 */
const CONTROL_FAILURE_LOG_MS=10*60_000,controlFailureLogged=new Map<string,number>();
export function logControlFailure(operation:string,code:string,native?:unknown,now=Date.now(),target?:string,log:(line:string)=>void=line=>console.warn(line)){
  // Control's own refusal behind COMMUNITY_COMPONENT_REFUSED (`refresh:community-not-enrolled`) or the failed registration
  // check behind COMMUNITY_COMPONENT_CONTEXT_INVALID (`registration:profile-mismatch`): already a short code pair, no values.
  const detail=typeof native==='string'&&/^[a-z0-9-]{1,40}:[a-z0-9-]{1,64}$/.test(native)?native:undefined;
  const seat=typeof target==='string'&&/^[1-9][0-9]?호$/.test(target)?target:undefined;
  const key=operation+' '+code+(detail?' '+detail:'')+(seat?' '+seat:''),last=controlFailureLogged.get(key);if(last!==undefined&&now-last<CONTROL_FAILURE_LOG_MS)return;
  if(controlFailureLogged.size>=64)controlFailureLogged.clear();controlFailureLogged.set(key,now);
  // Codes and a seat number only: no message text, names, IDs or secrets. console.warn reaches the installed app's api-sidecar.log.
  log(`[CommunityControl] ${new Date(now).toISOString()} ${operation} ${code}${detail?` native=${detail}`:''}${seat?` target=${seat}`:''}`);
}

/** No remote write, Keychain access or directory creation during construction/status. */
/**
 * 같은 요청 id → 같은 uuid. 휴대폰 봉투의 requestId는 uuid가 아닐 수 있는데(`[A-Za-z0-9_-]{8,160}`)
 * 대화 DB의 멱등 키는 uuid다. 그대로 넘기면 캐스팅에서 죽고, 매번 새로 만들면 재시도가 **두 번
 * 보낸다**. 그래서 결정적으로 유도한다.
 */
function stableRequestUuid(seed:string):string{
  const h=createHash('sha256').update('agentstoz-community-request:'+seed).digest('hex');
  const variant=((parseInt(h.slice(16,17),16)&0x3)|0x8).toString(16);
  return `${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-${variant}${h.slice(17,20)}-${h.slice(20,32)}`;
}

/**
 * `communityMobile`가 돌려주는 것. community-status의 원본 키가 그대로 지나가고(그대로
 * `remoteCommunityState`가 깎는다) 여기서 더해지는 것은 기기 목록·메시지·커서다.
 */
export interface AgentDialogueCommunityMobileSnapshot extends Record<string,unknown> {
  inside:boolean;
  roomId:string|null;
  devices:{ref:string;name:string;kind:'ops'|'project';platform?:CommunityDevicePlatform|null;opsReceiveReady?:true}[];
  messages:unknown[];
  senderRefs?:ReadonlyMap<string,string>;
  workroomSendBinding?:string;
}

export class AgentDialogueHost {
  private readonly deps:AgentDialogueHostDependencies;
  private readonly clock:()=>number;
  private readonly file:string;
  private loadedProfile:string|null=null;
  private loadedDeviceId:string|null=null;
  private registered=false;
  private enabled=new Map<string,EnabledEndpoint>();
  private pending=new Map<string,PendingGrant>();
  private approved=new Map<string,number>();
  private grants=new Map<string,ActiveGrant>();
  private revocations:PendingRevocation[]=[];
  private maintenanceRunning=false;
  /** endpointId -> active paired peer endpointId -> that pairing's expiry (ms). */
  private pairedPeers=new Map<string,{peers:Map<string,number>;expiresAt:number}>();
  /** One device-wide answer for the auto-join tick: local endpointId -> its paired peers. */
  private devicePairings:{pairs:Map<string,Set<string>>;expiresAt:number}|null=null;
  private autoJoinRunning=false;
  private controlPolling=false;
  /**
   * Why the last finished poll took what it took (2026-11-08: 1호 answered no other Mac for minutes while even its debug
   * log stayed empty — every way out of `controlPoll` that takes nothing was silent). `off`: no dialogue endpoint is on
   * here; `outside`: an endpoint is on but none is inside the community room; `inside`: membership was checked.
   * `failed` names every refused inbox purpose, including when all inboxes were refused. `via` is the mailbox read:
   * `relay` (the authenticated transport) or `database` (no Control link at start). A sender with the transport never
   * falls back to the database, so a `database` Mac never sees its requests, while the shared device list still shows it.
   */
  private lastControlInbox:{state:'unknown'|'off'|'outside'|'inside';failed:string[]}={state:'unknown',failed:[]};
  get controlInboxState():{state:'unknown'|'off'|'outside'|'inside';failed:readonly string[];via:'relay'|'database'}{
    return {...this.lastControlInbox,via:this.deps.controlTransport?'relay':'database'};
  }
  /**
   * The code of the last refused `agent` mailbox read, or null when it was read or not tried (2026-12-06 review F1). `failed` names
   * only the purpose, and a relay outage, a locked Windows console and a missing enrollment all fail it; the Windows install's own
   * receive notice (windowsOpsReceiver.ts) needs the cause. A bounded code only (`COMMUNITY_*`/`AGENT_DIALOGUE_*`), never a native
   * message; kept out of `controlInboxState`, so `/api/device-health` and `transport-status` answer exactly as before.
   */
  private lastAgentInboxRefusal:string|null=null;
  get controlAgentInboxRefusal():string|null{return this.lastAgentInboxRefusal;}
  /** endpointId -> this endpoint's standing community membership. Entering is the consent, so a
   *  member may talk in that room without a per-request approval; everything else still asks. */
  private community=new Map<string,CommunityMembership>();
  /** A cache miss shared by overlapping control, mobile, and MCP reads of the same endpoint. */
  private communityInFlight=new Map<string,{promise:Promise<CommunityMembership>;fresh:boolean}>();
  private communityRevision=0;
  /** A project already found inside is checked immediately after OPS on later scans. */
  private preferredCommunityEndpointId:string|null=null;
  /** 전달 대상 조회 캐시(ref → endpointId). 권한이 아니라 **조회**만 캐시한다 — DB가 매 요청마다 본다. */
  private forwardTargets:{byRef:Map<string,Pick<AgentDialogueControlDevice,'endpointId'|'deviceId'|'platform'>>;expiresAt:number}|null=null;
  /** 파생 비밀의 짧은 메모 — 폴링이 보호 저장소를 매번 읽지 않게. */
  private secrets=new Map<string,{value:string;expiresAt:number}>();
  /** 상대 기기가 마지막으로 답한 시각 — 되묻기 간격을 물러나게 할지 판단한다. */
  private controlAnsweredAt:number|null=null;
  private peerRouteAttempt=0;
  private peerRoutes=new Map<string,PeerRouteObservation>();
  /**
   * endpointId → the device and its reported OS from the last community device list, for log lines and the wording of a
   * refusal only (never routing or authority).
   */
  private endpointDevices=new Map<string,{deviceId:string;platform:CommunityDevicePlatform|null}>();
  /** Detached rows still waiting for their executor's `controlRespond`, each with its safety-net timer. */
  private detachedControls=new Map<string,ReturnType<typeof setTimeout>>();
  private pendingTeamMutations=new Set<string>();
  /** Rows an executor answered before the poll had marked them detached: no safety net is armed for them afterwards. */
  private answeredBeforeDetach=new Set<string>();
  /** requestId → the one post of that community notice (in flight or done). A failed post is forgotten so it can be retried. */
  private notices=new Map<string,Promise<{seq:number|null}>>();
  constructor(deps:AgentDialogueHostDependencies){
    this.deps=deps;this.clock=deps.now??Date.now;this.file=join(deps.appDataDir,FILE_NAME);
    deps.controlTransport?.bindMembership(async()=>{
      const self=await this.communityEndpoint();if(!self)return null;
      const result=await this.rpc('community-status',self.profileId,self.deviceId,self.secret,{sourceEndpointId:self.endpoint.endpointId});
      if(result.inside!==true||!Array.isArray(result.members))return null;
      const members=result.members.flatMap((value:unknown)=>{const row=value as Record<string,unknown>|null;
        return row&&typeof row.endpointId==='string'&&uuidPattern.test(row.endpointId)&&typeof row.deviceId==='string'
          ?[{endpointId:row.endpointId,deviceId:row.deviceId,name:typeof row.displayName==='string'?row.displayName:''}]:[];});
      return {profileId:self.profileId,deviceId:self.deviceId,sourceEndpointId:self.endpoint.endpointId,
        localEndpointIds:[...this.enabled.values()].map(value=>value.endpointId),members};
    });
  }
  /** The seat of the device a call goes to, for a log line; undefined without another device or a known seat. */
  private logTarget(args:Record<string,unknown>):string|undefined{
    const deviceId=this.targetDevice(args)?.deviceId;
    if(deviceId===undefined)return undefined;
    try{return this.deps.seatOf?.(deviceId)??undefined;}catch{return undefined;}
  }
  private targetDevice(args:Record<string,unknown>):{deviceId:string;platform:CommunityDevicePlatform|null}|undefined{
    if(typeof args.expectedTargetDeviceId==='string'){
      const deviceId=args.expectedTargetDeviceId;
      for(const device of this.endpointDevices.values())if(device.deviceId===deviceId)return device;
      return {deviceId,platform:null};
    }
    return typeof args.targetEndpointId==='string'?this.endpointDevices.get(args.targetEndpointId):undefined;
  }
  /**
   * A refused send to a Windows PC that is not in the authenticated directory reads as that PC's state, not as a missing
   * registration (2026-12-06, F5). Never for a receipt read: that sentence must not ask for the work to be sent again. Only
   * on the 'agent' route: the directory is filtered by the purpose's approval, and a Teams send keeps pointing to 「Teams 작업」.
   */
  private refusalVariant(code:string,error:unknown,args:Record<string,unknown>,purpose:'agent'|'teams',intent?:'ops-receipt-read'):CommunityControlTextVariant|undefined{
    const own=communityFailureVariant(error);if(own)return own;
    return purpose==='agent'&&intent!=='ops-receipt-read'&&code==='COMMUNITY_COMPONENT_PEER_UNAVAILABLE'&&this.targetDevice(args)?.platform==='win32'?'windows-peer':undefined;
  }
  private async controlRpc(operation:CommunityControlOperation,profileId:string,deviceId:string,secret:string,args:Record<string,unknown>,purpose:'agent'|'teams'='agent',intent?:'ops-receipt-read'){
    if(this.deps.controlTransport){
      try{return await this.deps.controlTransport.rpc(operation,profileId,deviceId,secret,args,purpose);}
      catch(error){
        const value=error as {code?:unknown;outcome?:unknown},code=typeof value?.code==='string'&&/^COMMUNITY_[A-Z_]+$/.test(value.code)?value.code:'COMMUNITY_CONTROL_UNAVAILABLE';
        logControlFailure(operation,code,(error as {native?:unknown})?.native,this.clock(),this.logTarget(args));
        const message=communityControlFailureText(code,purpose,this.refusalVariant(code,error,args,purpose,intent),intent)??(code.includes('STORE_')?'기존 제어 영수증을 읽거나 저장하지 못했습니다. 같은 요청을 다시 보내지 말고 저장소 상태를 확인하세요.'
          :code.includes('IDENTITY_')?COMMUNITY_CONTROL_IDENTITY_TEXT
          :code.includes('PEER_')||code.includes('TARGET_')?COMMUNITY_CONTROL_PEER_TEXT
          :code==='COMMUNITY_TEAMS_ROUTE_UNAVAILABLE'?'대상 기기의 Teams 수신 설정을 준비해 주세요.'
          :code.includes('BUSY')?'대기 중인 원격 요청이 많습니다. 기존 요청의 결과를 먼저 확인하세요.'
          :COMMUNITY_CONTROL_FALLBACK_TEXT);
        // The transport says 'unknown' when its receipt store or channel is uncertain; keep that, so controlCall never
        // calls such a send "not sent". Gate refusals (identity, issuer, relay, directory) carry 'not-run'.
        throw new AgentDialogueHostError(code,message,value?.outcome==='unknown'?504:409,value?.outcome==='unknown'?'unknown':undefined);
      }
    }
    return this.rpc(operation,profileId,deviceId,secret,args);
  }
  private identity(){
    const value=this.deps.identity();
    if(!value.profileId||!value.deviceId)throw new AgentDialogueHostError('AGENT_DIALOGUE_PROFILE_REQUIRED','공유 AgentsToZ 총괄 프로필과 기기를 연결하세요.');
    if(this.loadedProfile!==value.profileId||this.loadedDeviceId!==value.deviceId)this.load(value.profileId,value.deviceId);
    return value;
  }
  private load(profileId:string,deviceId:string){
    const priorProfile=this.loadedProfile,priorDevice=this.loadedDeviceId;
    const priorEndpoints=[...this.enabled.values()],priorRevocations=[...this.revocations];
    this.loadedProfile=profileId;this.loadedDeviceId=deviceId;this.registered=false;
    this.enabled.clear();this.pending.clear();this.approved.clear();this.grants.clear();this.revocations=[];this.pairedPeers.clear();this.devicePairings=null;this.invalidateCommunityMembership();this.preferredCommunityEndpointId=null;this.devicesCache=null;this.secrets.clear();this.forwardTargets=null;
    this.notices.clear();
    if(priorProfile&&priorDevice){
      this.revocations=[...priorRevocations,...priorEndpoints.map(item=>({
        endpointId:item.endpointId,profileId:priorProfile,deviceId:priorDevice}))];
      this.registered=this.revocations.length>0;
      try{this.save();}catch{
        this.loadedProfile=null;this.loadedDeviceId=null;
        throw new AgentDialogueHostError('AGENT_DIALOGUE_STORE_UNAVAILABLE','계정 전환 중 대화 연결 설정을 저장하지 못했습니다.');
      }
      return;
    }
    try{
      if(!promptGuideDirectory(this.deps.appDataDir))return;
      const bytes=readPromptGuideFile(this.file,64*1024);if(!bytes)return;
      let doc:Record<string,any>;
      try{doc=JSON.parse(bytes.toString('utf8'));}finally{bytes.fill(0);}
      if(![1,2].includes(doc.schemaVersion)||typeof doc.profileId!=='string'||!Array.isArray(doc.endpoints))
        throw new Error('invalid endpoint store');
      if(doc.schemaVersion===2&&(typeof doc.deviceId!=='string'||!doc.deviceId))throw new Error('missing stored device');
      const storedDevice=doc.schemaVersion===2?doc.deviceId as string:deviceId;
      this.registered=true;
      if(Array.isArray(doc.revocations))this.revocations=doc.revocations.filter((item:unknown):item is PendingRevocation=>
        !!item&&typeof item==='object'&&typeof (item as PendingRevocation).endpointId==='string'
        &&typeof (item as PendingRevocation).deviceId==='string').map((item:PendingRevocation)=>({
          endpointId:item.endpointId,deviceId:item.deviceId,
          profileId:typeof item.profileId==='string'?item.profileId:doc.profileId}));
      const switched=doc.profileId!==profileId||storedDevice!==deviceId;
      for(const item of doc.endpoints){
        if(!item||!['ops','project'].includes(item.kind)||typeof item.incarnationId!=='string'||typeof item.endpointId!=='string')continue;
        if(item.kind==='project'&&(typeof item.portId!=='string'||!item.portId))continue;
        if(switched){this.revocations.push({endpointId:item.endpointId,profileId:doc.profileId,deviceId:storedDevice});continue;}
        const target=item.kind==='ops'?{target:'ops' as const}:{portId:item.portId as string};
        this.enabled.set(key(target),{kind:item.kind,...(item.kind==='project'?{portId:item.portId}:{}),incarnationId:item.incarnationId,endpointId:item.endpointId,displayName:String(item.displayName??'').slice(0,120)});
      }
      if(switched)this.save();
    }catch{
      this.loadedProfile=null;this.loadedDeviceId=null;this.enabled.clear();this.revocations=[];this.pairedPeers.clear();this.devicePairings=null;this.invalidateCommunityMembership();this.preferredCommunityEndpointId=null;this.devicesCache=null;this.secrets.clear();this.forwardTargets=null;
      throw new AgentDialogueHostError('AGENT_DIALOGUE_STORE_UNAVAILABLE','저장된 대화 상대 설정을 읽지 못했습니다. 파일을 보존하고 점검하세요.');
    }
  }
  private save(){
    const directory=promptGuideDirectory(this.deps.appDataDir,true)!;
    const temporary=`${this.file}.${randomUUID()}.tmp`;
    const descriptor=openSync(temporary,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY,0o600);
    try{
      writeFileSync(descriptor,JSON.stringify({schemaVersion:2,profileId:this.loadedProfile,deviceId:this.loadedDeviceId,
        endpoints:[...this.enabled.values()],revocations:this.revocations})+'\n');fsyncSync(descriptor);
    }catch(error){closeSync(descriptor);unlinkSync(temporary);throw error;}
    closeSync(descriptor);
    renameSync(temporary,this.file);syncPromptGuideDirectory(directory);
  }
  /**
   * ⚠️ 파생 비밀을 짧게 메모한다. 이 호출은 보호 저장소를 읽는 **프로세스 spawn**이고(실측 13~28ms),
   * 제어 우편함 폴링은 활성일 때 0.6초마다 돈다 — 초당 ~1.7회를 그냥 쓰고 있었다(2026-10-05 감사).
   * 문자열은 지울 수 없으므로 TTL을 짧게 두고, 프로필 전환(`load`)과 공개 해제(`disable`)에서 비운다.
   */
  private async secret(profileId:string,deviceId:string,allowCreate=false):Promise<string>{
    const key=profileId+'\u0000'+deviceId;
    const cached=this.secrets.get(key);
    if(cached&&cached.expiresAt>this.clock())return cached.value;
    const value=await this.secretUncached(profileId,deviceId,allowCreate);
    this.secrets.set(key,{value,expiresAt:this.clock()+SECRET_CACHE_MS});
    return value;
  }
  private async secretUncached(profileId:string,deviceId:string,allowCreate=false):Promise<string>{
    if(this.deps.secret)return this.deps.secret(profileId,deviceId,allowCreate);
    const provider=createProductionPromptGuideKeyProvider({appDataDir:this.deps.appDataDir,namespace:{
      keychainService:'com.portmanager.portmanager.agent-dialogue.v1',keychainAccount:'device-master-v1',
      dpapiFile:'agent-dialogue.v1.key.dpapi',dpapiEntropy:'agentstoz-agent-dialogue-v1'}});
    const master=allowCreate?await provider.create():await provider.read();
    if(!master)throw new AgentDialogueHostError('AGENT_DIALOGUE_KEY_MISSING','기존 대화 기기 키가 없습니다. 새 키를 만들지 않고 연결을 중단했습니다.');
    try{return createHmac('sha256',master).update(`${profileId}\0${deviceId}`).digest('hex');}
    finally{master.fill(0);}
  }
  private prune(){
    const now=this.clock();
    for(const [id,value] of this.pending)if(value.expiresAt<=now)this.pending.delete(id);
    for(const [id,until] of this.approved)if(until<=now)this.approved.delete(id);
    for(const [id,value] of this.grants)if(value.expiresAt<=now)this.grants.delete(id);
  }
  /**
   * A deleted project kept advertising its endpoint to every peer until someone pressed 연결 끄기
   * (2026-10-04). Retire it like 연결 끄기 does, but drop only that endpoint's grants and requests so
   * other rooms keep working; the revocation queue revokes it remotely.
   */
  private retireUnregisteredProjects(registered:ReadonlySet<string>|undefined,profileId:string,deviceId:string){
    if(!registered)return;
    let changed=false;
    for(const [target,item] of [...this.enabled]){
      if(item.kind!=='project'||!item.portId||registered.has(item.portId))continue;
      this.enabled.delete(target);
      for(const [id,grant] of this.grants)if(grant.endpointId===item.endpointId)this.grants.delete(id);
      for(const [id,request] of this.pending)if(request.endpointId===item.endpointId)this.pending.delete(id);
      this.revocations.push({endpointId:item.endpointId,profileId,deviceId});changed=true;
    }
    if(changed){
      this.invalidateCommunityMembership();
      if(![...this.enabled.values()].some(item=>item.endpointId===this.preferredCommunityEndpointId))
        this.preferredCommunityEndpointId=null;
      this.save();
    }
  }
  /** A bounded host tick performs remote retention only for an already enabled profile. */
  async maintenance():Promise<void>{
    if(this.maintenanceRunning)return;
    this.maintenanceRunning=true;
    try{
      const {profileId,deviceId}=this.identity();
      if(!this.registered)return;
      let revocationError:unknown;
      try{this.retireUnregisteredProjects(await this.deps.registeredProjectIds?.(),profileId,deviceId);}
      catch(error){revocationError??=error;}
      for(const item of [...this.revocations]){
        try{
          const revocationSecret=await this.secret(item.profileId,item.deviceId);
          await this.deps.rpc('revoke-endpoint',item.profileId,item.deviceId,revocationSecret,{endpointId:item.endpointId});
          this.revocations=this.revocations.filter(candidate=>candidate.endpointId!==item.endpointId
            ||candidate.profileId!==item.profileId||candidate.deviceId!==item.deviceId);
          this.save();
        }catch(error){revocationError??=error;}
      }
      if(this.enabled.size>0){
        try{await this.syncDisplayNames(profileId,deviceId);}catch(error){revocationError??=error;}
        const secret=await this.secret(profileId,deviceId);
        // ⚠️ heartbeat 를 **직렬로** 돌면 공개한 엔드포인트 수만큼 왕복이 줄 선다(실측 101개 공개 →
        // 틱 하나가 101번의 직렬 RPC). 그 동안 단일 스레드 사이드카가 다른 요청을 받지 못한다.
        // 한꺼번에 101개를 던지지도 않는다 — 6개씩 끊어 보낸다. 하나가 실패해도 나머지는 보내고
        // (옛 동작은 첫 실패에서 멈춰 뒤쪽 엔드포인트가 조용히 늙었다) 첫 오류를 그대로 던진다.
        const beats=[...this.enabled.values()];
        let beatError:unknown;
        for(let index=0;index<beats.length;index+=MAINTENANCE_HEARTBEAT_CONCURRENCY){
          const results=await Promise.allSettled(beats.slice(index,index+MAINTENANCE_HEARTBEAT_CONCURRENCY)
            .map(item=>this.deps.rpc('heartbeat',profileId,deviceId,secret,{sourceEndpointId:item.endpointId,...this.platformArgs()})));
          for(const result of results)if(result.status==='rejected')beatError??=result.reason;
        }
        if(beatError)throw beatError;
        try{await this.autoJoinPairedInvitations();}catch(error){revocationError??=error;}
        await this.deps.rpc('prune',profileId,deviceId,secret,{});
      }
      if(revocationError)throw revocationError;
    }finally{this.maintenanceRunning=false;}
  }
  status(){
    this.identity();this.prune();
    return {enabled:[...this.enabled.entries()].map(([target,item])=>({target,kind:item.kind,portId:item.portId,
      endpointId:item.endpointId,displayName:item.displayName})),remoteRevocationPending:this.revocations.length,
      pending:[...this.pending.values()].sort((a,b)=>b.requestedAt-a.requestedAt).map(item=>({
        id:item.id,summary:item.summary,expiresAt:new Date(item.expiresAt).toISOString(),
        requestedAt:new Date(item.requestedAt).toISOString(),client:item.client,connection:item.connection,
        source:item.request.source,operation:item.request.operation,roomId:item.roomId??null}))};
  }
  /** Keep existing consent and endpoint identity when the local device nickname changes. */
  async refreshDisplayNames():Promise<{updated:number}>{
    const {profileId,deviceId}=this.identity();
    return this.syncDisplayNames(profileId,deviceId);
  }
  private async syncDisplayNames(profileId:string,deviceId:string):Promise<{updated:number}>{
    let secret:string|null=null,updated=0,firstError:unknown;
    // One project whose folder is briefly unreachable must not keep every later endpoint on its old name.
    for(const [target,item] of [...this.enabled]){
      try{
        const local=await this.deps.resolveTarget(item.kind==='ops'?{target:'ops'}:{portId:item.portId!});
        if(local.kind!==item.kind||local.kind==='project'&&local.portId!==item.portId){
          throw new AgentDialogueHostError('AGENT_DIALOGUE_SOURCE_MISMATCH','등록된 대화 대상을 다시 확인하세요.');
        }
        if(local.displayName===item.displayName)continue;
        if(!secret){
          secret=await this.secret(profileId,deviceId);
          await this.deps.rpc('register-device',profileId,deviceId,secret,{});
        }
        const result=await this.deps.rpc('register-endpoint',profileId,deviceId,secret,{
          kind:item.kind,...(item.kind==='project'?{portId:item.portId,memoryId:local.memoryId??null}:{}),
          incarnationId:item.incarnationId,displayName:local.displayName,...this.platformArgs()});
        if(typeof result.endpointId!=='string')throw new AgentDialogueHostError('AGENT_DIALOGUE_BAD_RECEIPT','대화 상대 이름 변경 영수증을 확인하지 못했습니다.');
        if(result.endpointId!==item.endpointId){
          this.pending.clear();this.approved.clear();this.grants.clear();this.invalidateCommunityMembership();
          if(this.preferredCommunityEndpointId===item.endpointId)this.preferredCommunityEndpointId=null;
        }
        this.enabled.set(target,{...item,endpointId:result.endpointId,displayName:local.displayName});
        this.save();updated++;
      }catch(error){firstError??=error;}
    }
    if(firstError)throw firstError;
    return {updated};
  }
  async enable(target:AgentDialogueTarget,consent:boolean){
    if(consent!==true)throw new AgentDialogueHostError('AGENT_DIALOGUE_CONSENT_REQUIRED','대화 본문과 대상 정보의 Supabase 저장에 동의해야 합니다.');
    const {profileId,deviceId}=this.identity();
    const local=await this.deps.resolveTarget(target);
    if(local.kind==='ops'&&'portId'in target||local.kind==='project'&&'target'in target)
      throw new AgentDialogueHostError('AGENT_DIALOGUE_SOURCE_MISMATCH','선택한 총괄 또는 프로젝트를 다시 확인하세요.');
    const previous=this.enabled.get(key(target));
    const secret=await this.secret(profileId,deviceId,true);
    await this.deps.rpc('register-device',profileId,deviceId,secret,{});
    const incarnationId=previous?.incarnationId??randomUUID();
    const result=await this.deps.rpc('register-endpoint',profileId,deviceId,secret,{
      kind:local.kind,...(local.kind==='project'?{portId:local.portId,memoryId:local.memoryId??null}:{}),
      incarnationId,displayName:local.displayName,...this.platformArgs()});
    if(typeof result.endpointId!=='string')throw new AgentDialogueHostError('AGENT_DIALOGUE_BAD_RECEIPT','대화 상대 등록 영수증을 확인하지 못했습니다.');
    this.enabled.set(key(target),{kind:local.kind,...(local.kind==='project'?{portId:local.portId}:{}),
      incarnationId,endpointId:result.endpointId,displayName:local.displayName});
    this.invalidateCommunityMembership(result.endpointId);
    if(previous?.endpointId&&previous.endpointId!==result.endpointId){
      this.invalidateCommunityMembership(previous.endpointId);
      if(this.preferredCommunityEndpointId===previous.endpointId)this.preferredCommunityEndpointId=null;
    }
    this.registered=true;
    this.save();
    return {endpointId:this.enabled.get(key(target))!.endpointId,kind:local.kind};
  }
  /**
   * The peers this endpoint is mutually paired with. A pairing is the 30-day equivalent of the QR
   * remote control's session: it removes the per-room approval for that exact couple and nothing
   * else. Every RPC still re-checks the profile, the device key and both endpoints' state, so a
   * stale cache can only cost one extra approval, never grant access.
   */
  private invalidateCommunityMembership(endpointId?:string){
    this.publishCommunityDirectory(false,[]);
    if(endpointId){
      this.community.delete(endpointId);
      this.communityInFlight.delete(endpointId);
    }else{
      // Profile changes and disabling the host fence every outstanding endpoint read.
      this.communityRevision++;
      this.community.clear();
      this.communityInFlight.clear();
    }
  }
  /** A DB function older than 20261107020000 ignores the extra argument, so this is sent unconditionally. */
  private platformArgs():{platform?:CommunityDevicePlatform}{return this.deps.platform?{platform:this.deps.platform}:{};}
  private publishCommunityDirectory(inside:boolean,devices:AgentDialogueControlDevice[]){
    try{this.deps.communityDirectory?.({inside,devices});}catch{/* Discovery failure cannot break the mailbox. */}
  }
  private async communityMembership(profileId:string,deviceId:string,secret:string,endpointId:string,fresh=false){
    const existing=this.communityInFlight.get(endpointId);
    if(fresh){
      // A fresh read bypasses a prior ordinary probe, while two overlapping fresh callers can
      // share the same server answer without invalidating one another.
      if(existing?.fresh)return existing.promise;
      this.invalidateCommunityMembership(endpointId);
    }else{
      const cached=this.community.get(endpointId);
      if(cached&&cached.expiresAt>this.clock())return cached;
      if(existing)return existing.promise;
    }
    const revision=this.communityRevision;
    let flight!:{promise:Promise<CommunityMembership>;fresh:boolean};
    const pending=(async()=>{
      const result=await this.rpc('community-status',profileId,deviceId,secret,{sourceEndpointId:endpointId});
      // A leave, disable, or profile change may finish while the network read is pending. The old
      // answer must neither authorize a caller nor fill the new identity's endpoint cache.
      if(revision!==this.communityRevision||this.communityInFlight.get(endpointId)!==flight
        ||this.loadedProfile!==profileId||this.loadedDeviceId!==deviceId
        ||![...this.enabled.values()].some(item=>item.endpointId===endpointId))
        return {roomId:null,inside:false,expiresAt:this.clock()};
      const value={roomId:typeof result.roomId==='string'?result.roomId:null,inside:result.inside===true,
        expiresAt:this.clock()+PAIRED_PEERS_TTL};
      this.community.set(endpointId,value);
      if(value.inside)this.publishCommunityDirectory(true,communityDeviceRows(result.members,deviceId));
      else if(![...this.community.values()].some(member=>member.inside&&member.expiresAt>this.clock()))
        this.publishCommunityDirectory(false,[]);
      return value;
    })();
    flight={promise:pending,fresh};
    this.communityInFlight.set(endpointId,flight);
    try{return await pending;}
    finally{if(this.communityInFlight.get(endpointId)===flight)this.communityInFlight.delete(endpointId);}
  }
  /** The CEO profile's community store. `UserProfileHost` enrolls a joined device itself; no person opts each Mac in. */
  async userProfileCommunity(operation: UserProfileCommunityOperation, args: Record<string, unknown> = {}) {
    const reading = operation === 'status' || operation === 'context';
    let self;
    try { self = await this.communityEndpoint(); }
    catch (error) {
      if (!(error instanceof AgentDialogueHostError)
        || !['AGENT_DIALOGUE_SHARED_PROFILE_REQUIRED','AGENT_DIALOGUE_DEVICE_REQUIRED','AGENT_DIALOGUE_PROFILE_REQUIRED'].includes(error.code)) throw error;
      self = null;
    }
    if (!self) {
      if (reading) return {enabled: false, joined: false};
      throw new AgentDialogueHostError('USER_PROFILE_COMMUNITY_REQUIRED', '아젠투지 대화의 커뮤니티에 먼저 입장하세요.');
    }
    if (args.expectedRoomId !== undefined && args.expectedRoomId !== self.roomId)
      throw new AgentDialogueHostError('USER_PROFILE_CONFLICT', '선임 프로필의 커뮤니티가 변경되었습니다.');
    const {expectedProfileRef, ...dbArgs} = args;
    const profileRef = ceoProfileReference(self.profileId);
    if (expectedProfileRef !== undefined && expectedProfileRef !== profileRef)
      throw new AgentDialogueHostError('USER_PROFILE_COMMUNITY_MISMATCH', '이 기기의 커뮤니티가 변경되었습니다.');
    const revision = this.communityRevision;
    const result = await this.rpc(`profile-${operation}`, self.profileId, self.deviceId, self.secret,
      {...dbArgs, expectedRoomId: self.roomId, sourceEndpointId: self.endpoint.endpointId});
    const identity = this.identity();
    if (revision !== this.communityRevision || identity.profileId !== self.profileId || identity.deviceId !== self.deviceId
      || ![...this.enabled.values()].some(endpoint => endpoint.endpointId === self.endpoint.endpointId) || result.roomId !== self.roomId)
      throw new AgentDialogueHostError('USER_PROFILE_COMMUNITY_DENIED', '커뮤니티 연결이 변경되었습니다.');
    return {...result, profileRef};
  }
  /**
   * Seats (「호」) and the 선임 lease (PLAN 4-1/4-3, 2026-11-29) through portmgr_community_seat_call. The rpc dependency
   * routes the `seat:` prefix there. Moving a device between seats is an app-screen action (Touch ID) — no AI path calls
   * the write operations; `read` and the lease are the sidecar's own.
   */
  communitySeat(operation: CommunitySeatOperation, args: Record<string, unknown> = {}) {
    return this.communityRoomOperation(`seat:${operation}`,args);
  }
  async communityHallReportSchedule(operation:'read'|'save',args:Record<string,unknown>={}) {
    const reply=await this.communityRoomOperation(`hall-schedule:${operation}`,args);
    return {roomId:reply.roomId,schedule:parseHallReportSchedule(reply.schedule)};
  }
  async communityHallReportDispatch(operation:'reserve'|'start-dispatch',args:{at:string;revision:string;epoch:number}){
    const reply=await this.communityRoomOperation(`hall-schedule:${operation}`,args);
    const result:unknown=reply.dispatch;
    if(result!=='owned'&&result!=='other'&&result!=='stale')throw Error('정기 업무보고 발송 권한을 확인하지 못했습니다.');
    return result;
  }
  private async communityRoomOperation(operation:string,args:Record<string,unknown>):Promise<Record<string,any>&{deviceId:string}>{
    const self = await this.communityEndpoint();
    if (!self) throw new AgentDialogueHostError('COMMUNITY_SEAT_COMMUNITY_REQUIRED', '아젠투지 대화의 커뮤니티에 먼저 입장하세요.');
    const revision = this.communityRevision;
    const result = await this.rpc(operation, self.profileId, self.deviceId, self.secret,
      {...args, expectedRoomId: self.roomId, sourceEndpointId: self.endpoint.endpointId});
    if (revision !== this.communityRevision || result.roomId !== self.roomId)
      throw new AgentDialogueHostError('COMMUNITY_SEAT_DENIED', '커뮤니티 연결이 변경되었습니다.');
    return {...result, deviceId: self.deviceId};
  }
  private async activePairings(profileId:string,deviceId:string,secret:string,endpointId:string,fresh=false):Promise<Map<string,number>>{
    const cached=this.pairedPeers.get(endpointId);
    if(!fresh&&cached&&cached.expiresAt>this.clock())return cached.peers;
    const result=await this.rpc('pairings',profileId,deviceId,secret,{sourceEndpointId:endpointId});
    const peers=new Map<string,number>();
    for(const row of Array.isArray(result.pairings)?result.pairings:[]){
      const value=row as Record<string,unknown>;
      if(value.state!=='active'||typeof value.peerEndpointId!=='string')continue;
      const until=typeof value.expiresAt==='string'?Date.parse(value.expiresAt):Number.NaN;
      peers.set(value.peerEndpointId,Number.isFinite(until)?until:this.clock()+PAIRED_PEERS_TTL);
    }
    this.pairedPeers.set(endpointId,{peers,expiresAt:this.clock()+PAIRED_PEERS_TTL});
    return peers;
  }
  /**
   * Join the rooms a paired peer opened, without a person. An unanswered invitation is exactly what
   * left cross-device dialogue silent (2026-10-04: the remote OPS never joined, so the room held
   * only the sender), and the 10-minute retention tick is far too slow for a conversation — this
   * runs on its own fast timer.
   *
   * Two device-wide reads per tick, not two per endpoint: a Mac can publish a hundred endpoints.
   * When this device has no active pairing the invitation read is skipped and the answer is reused
   * for a minute, so an unpaired Mac costs one RPC a minute. Only an active mutual pairing qualifies
   * and the join RPC re-checks both endpoints, so a stale cache cannot widen access.
   */
  async autoJoinPairedInvitations():Promise<{joined:number}>{
    if(this.autoJoinRunning)return {joined:0};
    this.autoJoinRunning=true;
    try{
      const {profileId,deviceId}=this.identity();
      if(!this.registered||this.enabled.size===0)return {joined:0};
      const secret=await this.secret(profileId,deviceId);
      const now=this.clock();
      if(this.devicePairings===null||this.devicePairings.expiresAt<=now){
        const listed=await this.rpc('device-pairings',profileId,deviceId,secret,{});
        const pairs=new Map<string,Set<string>>();
        for(const row of Array.isArray(listed.pairings)?listed.pairings:[]){
          const value=row as Record<string,unknown>;
          if(typeof value.sourceEndpointId!=='string'||typeof value.peerEndpointId!=='string')continue;
          const peers=pairs.get(value.sourceEndpointId)??new Set<string>();
          peers.add(value.peerEndpointId);pairs.set(value.sourceEndpointId,peers);
        }
        this.devicePairings={pairs,expiresAt:now+PAIRED_PEERS_TTL};
      }
      const {pairs}=this.devicePairings;
      if(pairs.size===0)return {joined:0};
      const found=await this.rpc('device-invitations',profileId,deviceId,secret,{});
      const mine=new Set([...this.enabled.values()].map(item=>item.endpointId));
      let joined=0;
      for(const row of Array.isArray(found.invitations)?found.invitations:[]){
        if(joined>=AUTO_JOIN_PER_TICK)break;
        const value=row as Record<string,unknown>;
        const source=value.sourceEndpointId;
        if(typeof source!=='string'||!mine.has(source))continue;
        if(typeof value.roomId!=='string'||typeof value.from!=='string')continue;
        if(!pairs.get(source)?.has(value.from))continue;
        await this.deps.rpc('join',profileId,deviceId,secret,
          {sourceEndpointId:source,roomId:value.roomId,requestId:randomUUID()});
        joined+=1;
      }
      return {joined};
    }finally{this.autoJoinRunning=false;}
  }
  /**
   * The app's own pairing surface. A click in 「아젠투지 설정」 is the approval — the same place every
   * other approval is given — so these do not open a pending request. They still re-check the
   * profile, the device key and that this exact local target is the enabled endpoint.
   */
  /**
   * 한 곳에서 보내므로, DB가 이 동작을 모르는 경우를 한 번만 설명하면 된다.
   *
   * ⚠️ `label` 은 **설명용 이름**이고 와이어로 가지 않는다. 커뮤니티의 보내기·읽기는 방 조작이라 RPC
   * 이름이 `send`·`read` 인데, 그 이름만 보면 「커뮤니티가 유휴로 거절됐다」를 커뮤니티 문제로 설명할 수
   * 없다(감사 2026-10-06: 이름 경로가 이중으로 막혀 원시 코드가 화면에 그대로 떴다).
   */
  private async rpc(operation:string,profileId:string,deviceId:string,secret:string,args:Record<string,unknown>,label=operation){
    try{return await this.deps.rpc(operation,profileId,deviceId,secret,args);}
    catch(error){
      const described=describeAgentDialogueRpcError(label,error);
      if(described)throw new AgentDialogueHostError(described.code,described.message,409);
      throw error;
    }
  }
  private async uiEndpoint(target:AgentDialogueTarget){
    const {profileId,deviceId}=this.identity();
    const endpoint=this.enabled.get(key(target));
    if(!endpoint)throw new AgentDialogueHostError('AGENT_DIALOGUE_NOT_ENABLED','이 총괄 또는 프로젝트의 대화 연결을 먼저 켜세요.');
    const local=await this.deps.resolveTarget(target);
    if(local.kind!==endpoint.kind||local.kind==='project'&&local.portId!==endpoint.portId)
      throw new AgentDialogueHostError('AGENT_DIALOGUE_SOURCE_CHANGED','등록 대상이 변경됐습니다. 연결을 다시 준비하세요.');
    return {profileId,deviceId,endpoint,secret:await this.secret(profileId,deviceId)};
  }
  async uiPeers(target:AgentDialogueTarget){
    const {profileId,deviceId,endpoint,secret}=await this.uiEndpoint(target);
    const result=await this.rpc('peers',profileId,deviceId,secret,{sourceEndpointId:endpoint.endpointId});
    return {peers:Array.isArray(result.peers)?result.peers:[]};
  }
  async uiPairings(target:AgentDialogueTarget){
    const {profileId,deviceId,endpoint,secret}=await this.uiEndpoint(target);
    const result=await this.rpc('pairings',profileId,deviceId,secret,{sourceEndpointId:endpoint.endpointId});
    return {pairings:Array.isArray(result.pairings)?result.pairings:[]};
  }
  async uiPair(target:AgentDialogueTarget,peerEndpointId:unknown,revoke=false){
    if(typeof peerEndpointId!=='string'||!uuidPattern.test(peerEndpointId))
      throw new AgentDialogueHostError('AGENT_DIALOGUE_PAIR_PEER_INVALID','연결할 상대를 다시 선택하세요.');
    const {profileId,deviceId,endpoint,secret}=await this.uiEndpoint(target);
    const result=await this.rpc(revoke?'pair-revoke':'pair',profileId,deviceId,secret,
      {sourceEndpointId:endpoint.endpointId,peerEndpointId,requestId:randomUUID()});
    this.pairedPeers.delete(endpoint.endpointId);this.devicePairings=null;
    return result;
  }
  async uiCommunity(target:AgentDialogueTarget,action:'status'|'join'|'leave'){
    const {profileId,deviceId,endpoint,secret}=await this.uiEndpoint(target);
    const result=await this.rpc(action==='status'?'community-status':`community-${action}`,
      profileId,deviceId,secret,{sourceEndpointId:endpoint.endpointId,
        ...(action==='status'?{}:{requestId:randomUUID()})});
    if(action!=="status"){
      this.invalidateCommunityMembership(endpoint.endpointId);this.devicesCache=null;
      if(action==='join')this.preferredCommunityEndpointId=endpoint.endpointId;
      else if(this.preferredCommunityEndpointId===endpoint.endpointId)this.preferredCommunityEndpointId=null;
    }
    if(this.loadedProfile===profileId&&this.loadedDeviceId===deviceId&&result.inside===true)
      this.publishCommunityDirectory(true,communityDeviceRows(result.members,deviceId));
    return result;
  }
  /**
   * The local endpoint that speaks for this device in the community: the OPS endpoint when it is
   * inside, otherwise any enabled endpoint that is. Membership is cached for a minute. A Mac with
   * many outside endpoints still needs to check them all when that cache expires, so probe in a
   * bounded pool rather than waiting for each network round trip serially. An active project is
   * remembered and checked just after OPS next time; this keeps the common joined case small.
   */
  private async communityEndpoint(fresh=false):Promise<{profileId:string;deviceId:string;secret:string;endpoint:EnabledEndpoint;roomId:string}|null>{
    const {profileId,deviceId}=this.identity();
    if(!this.registered||this.enabled.size===0)return null;
    const secret=await this.secret(profileId,deviceId);
    if(this.loadedProfile!==profileId||this.loadedDeviceId!==deviceId)return null;
    const ordered=[...this.enabled.values()].sort((a,b)=>
      (a.kind==='ops'?0:1)-(b.kind==='ops'?0:1)
      ||(a.endpointId===this.preferredCommunityEndpointId?-1:0)-(b.endpointId===this.preferredCommunityEndpointId?-1:0));
    // OPS takes precedence even if a project is also inside. Checking it first avoids the
    // unnecessary burst on the usual OPS device.
    const first=ordered.shift()!;
    const firstMembership=await this.communityMembership(profileId,deviceId,secret,first.endpointId,fresh);
    if(this.loadedProfile!==profileId||this.loadedDeviceId!==deviceId)return null;
    if(firstMembership.inside&&firstMembership.roomId){
      this.preferredCommunityEndpointId=first.endpointId;
      return {profileId,deviceId,secret,endpoint:first,roomId:firstMembership.roomId};
    }
    const preferredIndex=ordered.findIndex(endpoint=>endpoint.endpointId===this.preferredCommunityEndpointId);
    if(preferredIndex>=0){
      const preferred=ordered.splice(preferredIndex,1)[0]!;
      const membership=await this.communityMembership(profileId,deviceId,secret,preferred.endpointId,fresh);
      if(this.loadedProfile!==profileId||this.loadedDeviceId!==deviceId)return null;
      if(membership.inside&&membership.roomId)
        return {profileId,deviceId,secret,endpoint:preferred,roomId:membership.roomId};
      this.preferredCommunityEndpointId=null;
    }
    for(let offset=0;offset<ordered.length;offset+=COMMUNITY_STATUS_CONCURRENCY){
      if(this.loadedProfile!==profileId||this.loadedDeviceId!==deviceId)return null;
      const batch=ordered.slice(offset,offset+COMMUNITY_STATUS_CONCURRENCY);
      const memberships=await Promise.all(batch.map(endpoint=>
        this.communityMembership(profileId,deviceId,secret,endpoint.endpointId,fresh)));
      if(this.loadedProfile!==profileId||this.loadedDeviceId!==deviceId)return null;
      for(let index=0;index<batch.length;index++){
        const membership=memberships[index]!;
        if(!membership.inside||!membership.roomId)continue;
        const endpoint=batch[index]!;
        this.preferredCommunityEndpointId=endpoint.endpointId;
        return {profileId,deviceId,secret,endpoint,roomId:membership.roomId};
      }
    }
    return null;
  }
  /**
   * 휴대폰에서 보는 커뮤니티 — 상태·읽기·보내기. UI 경로이므로 MCP 승인 장부를 거치지 않는다:
   * 부르는 쪽은 이미 이 Mac의 원격 제어 페어링과 SAS 승인을 통과한 기기이고, api-server가 요청 대상이
   * **이 Mac의 OPS 프로젝트**인지 먼저 본다.
   *
   * ⚠️ 방 id와 참여자 id는 **여기서 정한다** — 휴대폰이 보낸 값을 쓰지 않는다. 휴대폰은 커서(`afterSeq`)와
   * 보낼 글만 준다. 커뮤니티에 들어가고 나가는 것은 여전히 Mac 화면에서만 한다.
   */
  async communityMobile(action:'status'|'read'|'send',options:{
    afterSeq?:number;text?:string;requestId?:string;firstReadTail?:number;
    opsReceiverStatus?:true;messageDeviceRefs?:true;workroom?:true;expectedSendBinding?:string;
  }={}):Promise<AgentDialogueCommunityMobileSnapshot>{
    // ⚠️ `fresh=true`로 부르지 않는다. 그러면 멤버십 캐시를 건너뛰어 `community-status`를 한 번 더
    // 쓰고(아래에서 또 부른다) 보호 저장소 읽기도 두 번이 된다 — 휴대폰이 12초마다 두드리는 경로라
    // 그 비용이 지연에 그대로 붙었다(2026-10-05 감사). 캐시는 멤버십 **조회**뿐이고, 입장·나가기는
    // 캐시를 비우며(`uiCommunity`) 아래 status가 `inside`를 **다시** 확인하므로 판정이 늙지 않는다.
    const self=await this.communityEndpoint();
    if(!self){
      if(action!=='status')throw new AgentDialogueHostError('AGENT_DIALOGUE_COMMUNITY_OUTSIDE',
        '이 기기가 먼저 커뮤니티에 입장해야 합니다. 이 기기의 AgentsToZ 「커뮤니티 입장·승인」(아젠투지 설정 옆)에서 입장하세요.');
      // 입장 전에도 방이 있는지는 보여 준다 — 「커뮤니티가 없다」와 「아직 안 들어갔다」는 다르다.
      const ops=[...this.enabled.values()].sort((a,b)=>(a.kind==='ops'?0:1)-(b.kind==='ops'?0:1))[0];
      if(!ops)return {inside:false,roomId:null,unread:0,nextSeq:0,members:[],devices:[],messages:[]};
      const {profileId,deviceId}=this.identity();
      const secret=await this.secret(profileId,deviceId);
      const status=await this.rpc('community-status',profileId,deviceId,secret,{sourceEndpointId:ops.endpointId});
      return {...status,inside:false,roomId:typeof status.roomId==='string'?status.roomId:null,devices:[],messages:[],selfEndpointId:ops.endpointId};
    }
    const status=await this.rpc('community-status',self.profileId,self.deviceId,self.secret,{sourceEndpointId:self.endpoint.endpointId});
    const participantId=typeof status.participantId==='string'?status.participantId:null;
    if(status.inside!==true||!participantId)throw new AgentDialogueHostError('AGENT_DIALOGUE_COMMUNITY_OUTSIDE',
      '이 기기가 커뮤니티에서 나갔습니다. 이 기기의 AgentsToZ 「아젠투지 설정」에서 다시 입장하세요.');
    const roomId=options.workroom&&typeof status.roomId==='string'?status.roomId:self.roomId;
    const workroomSendBinding=options.workroom?createHash('sha256').update(JSON.stringify([
      self.profileId,self.deviceId,roomId,self.endpoint.endpointId,participantId,
    ])).digest('hex'):undefined;
    const changed=options.expectedSendBinding!==undefined&&options.expectedSendBinding!==workroomSendBinding;
    if(action==='send'&&changed)throw new AgentDialogueHostError('AGENT_DIALOGUE_COMMUNITY_CHANGED',
      '보낼 때의 대화 연결이 바뀌었습니다. 현재 방을 다시 확인하세요.',409);
    const roomNextSeq=Number.isSafeInteger(status.nextSeq)?Number(status.nextSeq):0;
    const deviceRows:AgentDialogueControlDevice[]=communityDeviceRows(status.members,self.deviceId);
    if(options.opsReceiverStatus)await this.addWindowsAgentReadiness(self,deviceRows);
    const devices=deviceRows.map(device=>({ref:communityDeviceRef(device.endpointId),name:device.displayName,kind:device.kind,
      ...(device.platform?{platform:device.platform}:{}),...(device.opsReceiveReady?{opsReceiveReady:device.opsReceiveReady}:{})}));
    const args={sourceEndpointId:self.endpoint.endpointId,roomId,participantId};
    if(action==='send'){
      // 사람이 휴대폰에서 적어 보내는 말은 상대 AI가 답하거나 실행할 것 — 그래서 `question`이다.
      await this.rpc('send',self.profileId,self.deviceId,self.secret,
        {...args,requestId:options.requestId?stableRequestUuid(options.requestId):randomUUID(),kind:'question',text:options.text??''},
        'community-send');
    }
    // 커서가 방의 끝이면 읽지 않는다. SQL은 `afterSeq>=next_seq`를 CURSOR_INVALID로 거절하므로
    // 빈 방을 새로고침하는 것만으로 오류가 났다. 보낸 직후에는 자기 줄까지 함께 받는다.
    let messages:unknown[]=[],nextSeq=roomNextSeq;
    // 커서를 주지 않은 `send`는 읽지 않는다 — 0부터 읽으면 가장 **오래된** 7건이 돌아와 방금 보낸 말
    // 대신 옛 대화가 보인다. 커서는 읽은 쪽만 안다.
    const cursorGiven=!changed&&Number.isSafeInteger(options.afterSeq);
    if(action==='read'||action==='send'&&cursorGiven){
      const given=Math.max(0,Math.min(cursorGiven?Number(options.afterSeq):0,roomNextSeq));
      // 보낸 직후에는 **보낸 줄 앞**에서 읽어야 그 줄이 들어온다 — 방금 쓴 메시지의 seq가 보내기 전의
      // next_seq이고 `read`는 `seq>afterSeq`만 주므로, 커서가 그 끝에 있으면 자기 말이 빠진다.
      // 처음 여는 화면(커서 0)은 방의 **끝 몇 줄**부터 읽는다. 읽기는 오래된 것부터 오므로 0에서 시작하면
      // 며칠 전 대화가 먼저 보이고, 한 번에 몇 줄씩이라 최신에 닿기까지 몇 분이 걸렸다(2026-10-06 실기).
      const first=action==='read'&&given===0;
      const tail=first&&Number.isSafeInteger(options.firstReadTail)?Math.max(1,Math.min(COMMUNITY_FIRST_READ_TAIL_MAX,Number(options.firstReadTail))):COMMUNITY_FIRST_READ_TAIL;
      const after=action==='send'?Math.max(0,Math.min(given,roomNextSeq-1))
        :first?Math.max(0,roomNextSeq-1-tail):given;
      if(after<nextSeq||action==='send'){
        // One call, except a first read asked for more lines than one call returns: it reads on from the cursor the last
        // call reached, while the room has more, until it holds the tail. The phone's first read stays one call.
        const calls=first?Math.max(1,Math.ceil(tail/COMMUNITY_READ_PAGE)):1;
        let cursor=after;
        for(let call=1;;call++){
          const read=await this.rpc('read',self.profileId,self.deviceId,self.secret,{...args,afterSeq:cursor},'community-read');
          if(Array.isArray(read.events))messages.push(...read.events);
          const reached=Number.isSafeInteger(read.nextSeq)?Number(read.nextSeq):null;
          if(reached!==null)nextSeq=reached;
          if(call>=calls||read.hasMore!==true||reached===null||reached<=cursor||messages.length>=tail)break;
          cursor=reached;
        }
      }else nextSeq=after;
    }
    const senderRefs=new Map<string,string>();
    if(options.messageDeviceRefs&&messages.length&&Array.isArray(status.members)){
      // The device room is represented by OPS even when a project endpoint on that device wrote the message.
      const refsByDevice=new Map(deviceRows.map((device,index)=>[device.deviceId,devices[index]!.ref]));
      for(const member of status.members){
        const ref=refsByDevice.get(member?.deviceId);
        if(ref&&typeof member?.participantId==='string')senderRefs.set(member.participantId,ref);
      }
    }
    return {...status,inside:true,roomId,devices,messages,nextSeq,selfEndpointId:self.endpoint.endpointId,selfParticipantId:participantId,
      ...(options.messageDeviceRefs?{senderRefs}:{}),...(workroomSendBinding?{workroomSendBinding}:{})};
  }
  /**
   * 휴대폰이 고른 다른 아젠투지에 요청 하나를 넘긴다. 참조는 **지금의** 커뮤니티 목록에서 되찾으므로
   * 그 기기가 나갔으면 가리킬 것이 없다(fail-closed).
   */
  async communityForward(deviceRef:string,request:Record<string,unknown>,timeoutMs?:number):Promise<Record<string,unknown>>{
    // ⚠️ 참조 되돌리기를 **매 요청마다** 다시 하지 않는다. `controlDevices()`는 멤버십 확인 +
    // community-status RPC(그리고 그 앞의 보호 저장소 읽기)를 critical path에서 또 하는데, 전달은
    // 터미널 읽기마다 일어나므로 그 비용이 지연에 그대로 붙었다(2026-10-05 감사). 10초 캐시로 묶는다.
    // 권한이 캐시되는 것이 아니다 — DB가 **모든 제어 요청마다** 양쪽 멤버십을 다시 보므로, 캐시는
    // 「ref → endpointId」 조회뿐이고 나간 기기에 보내면 그쪽에서 거절된다.
    const now=this.clock();
    let target=this.forwardTargets&&this.forwardTargets.expiresAt>now
      ?this.forwardTargets.byRef.get(deviceRef)??null:null;
    if(!target){
      const {devices}=await this.controlDevices();
      const byRef=new Map(devices.map(({endpointId,deviceId,platform})=>[communityDeviceRef(endpointId),{endpointId,deviceId,platform}]));
      this.forwardTargets={byRef,expiresAt:this.clock()+FORWARD_TARGET_CACHE_MS};
      target=byRef.get(deviceRef)??null;
    }
    if(!target)throw new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_TARGET_INVALID',
      '그 아젠투지가 지금 커뮤니티에 없습니다. 기기 목록을 새로고침하세요.',404);
    if(target.platform==='win32'&&!this.deps.controlTransport)
      throw new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_NATIVE_REQUIRED','Windows 원격 워크룸의 인증된 커뮤니티 연결을 확인하세요.',403,'not-sent');
    try{return await this.controlCall(target.endpointId,request,timeoutMs,
      target.platform==='win32'?{expectedTargetDeviceId:target.deviceId}:{});}
    catch(error){
      // 상대가 커뮤니티에서 나갔거나 끝점이 바뀐 신호 — 다음 요청은 새로 조회하게 캐시를 버린다.
      const text=error instanceof Error?error.message:String(error);
      if(!text.includes('AGENT_DIALOGUE_CONTROL_TIMEOUT'))this.forwardTargets=null;
      // 캐시된 참조로 보냈다가 DB가 「그 기기는 지금 멤버가 아니다」로 거절한 경우, 사용자에게는
      // 조회가 먼저 걸렀을 때와 **같은 문장**을 보여준다(권한 판정은 여전히 DB가 한다).
      // ⚠️ 클래스가 아니라 **문구**로 본다 — 이 예외는 SQL의 raise이고, 경로에 따라 평범한 Error로도
      // 오고 api-server의 rpc 래퍼를 거쳐 AgentDialogueHostError로도 온다.
      if(text.includes('AGENT_DIALOGUE_CONTROL_TARGET_UNAVAILABLE'))
        throw new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_TARGET_INVALID',
          '그 아젠투지가 지금 커뮤니티에 없습니다. 기기 목록을 새로고침하세요.',404);
      throw error;
    }
  }
  /** Other devices in this profile's community that this Mac can drive. Display only: the database
   *  re-checks membership on every control request. */
  /**
   * ⚠️ `unread`·`lastMessageAt`은 **덤이다** — 이 호출이 이미 `community-status`를 부르므로 RPC가 늘지
   * 않는다. 워크룸의 15초 기기 조회가 그대로 「읽지 않음 N개」를 싣고 오게 해서, 맥 대화창이 접혀 있는
   * 동안 따로 두드리지 않게 하는 것이 목적이다.
   */
  /** Several windows (main, pop-outs, the dock) ask for the same list within seconds: one RPC answers them all. */
  private devicesCache:{readAt:number|null;value:Promise<{inside:boolean;deviceId:string;devices:AgentDialogueControlDevice[];unread:number;lastMessageAt:string|null}>}|null=null;
  controlDevices():Promise<{inside:boolean;deviceId:string;devices:AgentDialogueControlDevice[];unread:number;lastMessageAt:string|null}>{
    // Share a pending read even when the network takes longer than the cache lifetime.
    if(this.devicesCache&&(this.devicesCache.readAt===null||this.clock()-this.devicesCache.readAt<5_000))return this.devicesCache.value;
    const value=this.loadControlDevices();
    this.devicesCache={readAt:null,value};
    value.then(()=>{
      if(this.devicesCache?.value===value)this.devicesCache.readAt=this.clock();
    },()=>{if(this.devicesCache?.value===value)this.devicesCache=null;});
    return value;
  }
  /**
   * deviceId -> why this Mac's last check did not open that Windows PC for OPS (2026-12-06). A bounded code only — no ID,
   * key or native message — for the local 「아젠투지 대화」 window and OPS tools. Each send is checked again.
   */
  private windowsOpsBlocked=new Map<string,WindowsOpsPeerReason>();
  private noteWindowsOpsBlocked(deviceId:string,reason:WindowsOpsPeerReason|null){
    this.windowsOpsBlocked.delete(deviceId);
    if(!reason)return;
    if(this.windowsOpsBlocked.size>=WINDOWS_OPS_BLOCKED_MAX)this.windowsOpsBlocked.delete(this.windowsOpsBlocked.keys().next().value!);
    this.windowsOpsBlocked.set(deviceId,reason);
  }
  // A signed agent route can be used to check Workroom readiness. An OPS endpoint is also necessary for OPS requests.
  // A failed check opens nothing, as before; it now keeps why (2026-12-06: it was swallowed, so the window could only guess).
  private async addWindowsAgentReadiness(self:{profileId:string;deviceId:string},devices:AgentDialogueControlDevice[]){
    const windows=devices.filter(device=>device.platform==='win32');
    if(!windows.length)return;
    const transport=this.deps.controlTransport;
    let ready:ReadonlySet<string>|null=null,failure:WindowsOpsPeerReason|null=null;
    if(!transport?.authorizedOpsPeers)failure='this-mac-unlinked';
    else{
      try{ready=await transport.authorizedOpsPeers(self.profileId,self.deviceId,windows.map(row=>row.deviceId));}
      catch(error){failure=windowsOpsPeerReasonFromError(error);}
    }
    for(const device of windows){
      if(!ready?.has(device.deviceId)){this.noteWindowsOpsBlocked(device.deviceId,failure??'not-approved');continue;}
      // Approved, but with no OPS endpoint (a project-only PC): it says so, not 「approval not confirmed」 with the four steps (review F4).
      this.noteWindowsOpsBlocked(device.deviceId,device.kind==='ops'?null:'project-only');
      device.windowsAgentReady=true;
      if(device.kind==='ops')device.opsReceiveReady=true;
    }
  }

  private async loadControlDevices():Promise<{inside:boolean;deviceId:string;devices:AgentDialogueControlDevice[];unread:number;lastMessageAt:string|null}>{
    // ⚠️ `fresh=true`로 부르지 않는다 — `communityMobile`과 같은 이유다(2026-10-05 감사). 멤버십 캐시를
    // 건너뛰면 바로 아래의 `community-status`와 **같은 인자로 두 번** 부르게 되고, 입장하지 않은 Mac은
    // 공개한 엔드포인트 **전부**를 매 호출 순회한다(실측 101개 공개 → 15초마다 101 RPC). 이 함수는
    // 워크룸의 15초 기기 조회가 부르고 팝아웃 창마다 늘어난다. 입장·나가기는 캐시를 비우므로
    // (`uiCommunity`) 판정이 늙지 않고, 아래 status가 `inside`를 어차피 다시 확인한다.
    const self=await this.communityEndpoint();
    const {deviceId}=this.identity();
    const outside={inside:false,deviceId,devices:[],unread:0,lastMessageAt:null};
    if(!self)return outside;
    const endpointId=self.endpoint.endpointId,roster=this.devicesCache;
    const result=await this.rpc('community-status',self.profileId,self.deviceId,self.secret,{sourceEndpointId:endpointId});
    const inside=result.inside===true;
    const devices=inside?communityDeviceRows(result.members,deviceId):[];
    if(inside)await this.addWindowsAgentReadiness(self,devices);
    // A leave or profile switch clears the device list. An ordinary membership refresh can
    // run alongside this read and still confirm the same endpoint is inside.
    if(this.devicesCache!==roster||!this.community.get(endpointId)?.inside)return outside;
    if(!inside){
      this.invalidateCommunityMembership(endpointId);
      this.community.set(endpointId,{roomId:null,inside:false,expiresAt:this.clock()+PAIRED_PEERS_TTL});
      return outside;
    }
    this.publishCommunityDirectory(true,communityDeviceRows(result.members,deviceId));
    this.endpointDevices=new Map(devices.slice(0,256).map(device=>[device.endpointId,{deviceId:device.deviceId,platform:device.platform??null}]));
    return {inside:true,deviceId,devices,
      unread:Number.isSafeInteger(result.unread)&&Number(result.unread)>0?Number(result.unread):0,
      lastMessageAt:typeof result.lastMessageAt==='string'?result.lastMessageAt:null};
  }
  /**
   * Run one request on another community device and wait for its answer. The request waits in the
   * database until that device's sidecar takes it (it polls fast while it is being driven), so the
   * deadline here is the whole round trip. A timeout is an unknown outcome, not a refusal: the
   * other Mac may still execute a request it took just before the deadline.
   */
  async controlCall(targetEndpointId:unknown,request:Record<string,unknown>,timeoutMs=AGENT_DIALOGUE_CONTROL_TIMEOUT_MS,
    options:AgentDialogueControlCallOptions={}):Promise<Record<string,unknown>>{
    if(typeof targetEndpointId!=='string'||!uuidPattern.test(targetEndpointId))
      throw new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_TARGET_INVALID','제어할 기기를 다시 선택하세요.',400);
    const readsOpsReceipt=request.kind==='ops-request'&&(request.operation==='status'||request.operation==='threads');
    const intent=readsOpsReceipt?'ops-receipt-read':undefined;
    const expectedTarget=options.expectedTargetDeviceId;
    if(expectedTarget!==undefined&&(!uuidPattern.test(expectedTarget)||!this.deps.controlTransport))
      throw new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_TARGET_INVALID','선택한 기기의 인증된 연결을 확인하지 못했습니다.',409,'not-sent');
    const self=await this.communityEndpoint();
    if(!self)throw new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_NOT_IN_COMMUNITY','이 기기가 커뮤니티에 입장해야 다른 기기를 제어할 수 있습니다.');
    if(options.sourceEndpointId!==undefined&&options.sourceEndpointId!==self.endpoint.endpointId)
      throw new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_SOURCE_CHANGED',readsOpsReceipt?'이 기기의 커뮤니티 끝점이 바뀌었습니다.':'이 기기의 커뮤니티 끝점이 바뀌어 보내지 않았습니다.');
    const agentRoute = (options.transportPurpose ?? 'agent') === 'agent'
      && this.deps.controlTransport && request.kind === 'ops-request';
    const attempt = agentRoute ? ++this.peerRouteAttempt : null;
    const sent=await this.controlRpc('control-send',self.profileId,self.deviceId,self.secret,
      {sourceEndpointId:self.endpoint.endpointId,targetEndpointId,request,...(expectedTarget?{expectedTargetDeviceId:expectedTarget}:{})},options.transportPurpose??'agent',intent).catch(error=>{
        // The target left the community: the shared device list must not keep offering it.
        if(`${(error as {code?:unknown})?.code} ${(error as Error)?.message}`.includes('TARGET_UNAVAILABLE'))this.devicesCache=null;
        // The authenticated transport returns the row ID before any I/O, so every refusal it throws was never sent. The
        // database fallback may commit and lose its reply; it stays untagged (unknown).
        if(this.deps.controlTransport&&error instanceof AgentDialogueHostError&&error.delivery!=='unknown')
          throw new AgentDialogueHostError(error.code,error.message,error.status,'not-sent');
        throw error;
      });
    if(typeof sent.controlId!=='string')throw new AgentDialogueHostError('AGENT_DIALOGUE_BAD_RECEIPT','제어 요청 영수증을 확인하지 못했습니다.',409,'unknown');
    // A callback bug must not turn a sent row into a failure that looks unsent.
    try{options.onSent?.({controlId:sent.controlId,sourceEndpointId:self.endpoint.endpointId,
      targetDeviceId:typeof sent.targetDeviceId==='string'?sent.targetDeviceId:null});}catch{}
    const observeRoute = (state: AgentDialoguePeerRouteEvidence) => {
      if (attempt === null || typeof sent.targetDeviceId !== 'string' || !uuidPattern.test(sent.targetDeviceId)) return;
      if (expectedTarget !== undefined && sent.targetDeviceId !== expectedTarget) return;
      const previous = this.peerRoutes.get(targetEndpointId);
      if (previous && previous.attempt > attempt) return;
      this.peerRoutes.delete(targetEndpointId);
      this.peerRoutes.set(targetEndpointId, {
        profileId: self.profileId, sourceDeviceId: self.deviceId, sourceEndpointId: self.endpoint.endpointId,
        targetDeviceId: sent.targetDeviceId, attempt, observedAt: this.clock(), state,
      });
      if (this.peerRoutes.size > PEER_ROUTE_EVIDENCE_LIMIT) this.peerRoutes.delete(this.peerRoutes.keys().next().value!);
    };
    const deadline=this.clock()+timeoutMs;
    // 되묻기는 150ms에서 시작해 400ms까지 물러났다. 상대가 **방금 답한 적 있으면**(활성) 그 물러남이
    // 왕복마다 최대 0.25초를 그냥 보태므로 150ms로 고정한다 — 쓰기가 아니라 `control-result` 읽기다.
    const activePeer=this.controlAnsweredAt!==null&&this.clock()-this.controlAnsweredAt<COMMUNITY_CONTROL_ACTIVE_WINDOW_MS;
    for(let delay=150;;delay=activePeer?150:Math.min(delay+100,400)){
      const result=await this.controlRpc('control-result',self.profileId,self.deviceId,self.secret,
        {sourceEndpointId:self.endpoint.endpointId,controlIds:[sent.controlId]},'agent',intent);
      const answer=(Array.isArray(result.results)?result.results:[]).find((row:any)=>row?.controlId===sent.controlId) as {response?:unknown}|undefined;
      if(answer){
        if(!answer.response||typeof answer.response!=='object'||Array.isArray(answer.response))
          throw new AgentDialogueHostError('AGENT_DIALOGUE_BAD_RECEIPT','상대 기기의 응답을 확인하지 못했습니다.',409,'unknown');
        this.controlAnsweredAt=this.clock();
        observeRoute('recent-response');
        return answer.response as Record<string,unknown>;
      }
      // The authenticated transport could not open a channel to the other Mac, so the request never left this one. Say so
      // now rather than at the deadline as an unknown outcome (only that transport reports it; the database never does).
      const unreached=(Array.isArray(result.unreached)?result.unreached:[]).find((row:any)=>row?.controlId===sent.controlId) as {code?:unknown}|undefined;
      if(unreached){
        const cause=typeof unreached.code==='string'&&/^COMMUNITY_[A-Z_]{1,60}$/.test(unreached.code)?unreached.code:'COMMUNITY_CONTROL_UNAVAILABLE';
        if (cause === 'COMMUNITY_PEER_OFFLINE' || cause === 'COMMUNITY_HANDSHAKE_TIMEOUT') observeRoute('recent-unreachable');
        const target=typeof sent.targetDeviceId==='string'?{expectedTargetDeviceId:sent.targetDeviceId}:{targetEndpointId};
        logControlFailure('control-open',cause,undefined,this.clock(),this.logTarget(target));
        const specific=communityControlFailureText(cause,options.transportPurpose??'agent',this.refusalVariant(cause,undefined,target,options.transportPurpose??'agent',intent),intent);
        const fallback=readsOpsReceipt?'상대 기기와 커뮤니티 연결을 맺지 못했습니다. 상대 기기에서 AgentsToZ와 커뮤니티 연결을 확인하세요.':AGENT_DIALOGUE_CONTROL_UNREACHED_TEXT;
        throw new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_UNREACHED',specific??fallback,409,'not-sent');
      }
      if(this.clock()+delay>deadline)throw new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_TIMEOUT',
        '상대 기기가 제때 답하지 않았습니다. 그 기기의 AgentsToZ가 켜져 있는지 확인하세요.'+(readsOpsReceipt?'':' 요청이 실행됐는지는 알 수 없습니다.'),504,'unknown');
      await new Promise(resolve=>setTimeout(resolve,delay));
    }
  }
  /**
   * Take and run the requests other community devices addressed to this Mac, one at a time and in
   * the order they were sent. Returns how many ran so the caller can poll faster while driven.
   * An executor failure becomes that request's error answer; it never stops the others.
   */
  /**
   * 한 제어 요청의 실행 마감. 넘으면 **보내는 쪽에 먼저 답하고** 폴을 이어간다 — 실행 자체는 취소하지
   * 않고 늦은 결과만 버린다(이 저장소의 「알 수 없음」 선례와 같다). 버려진 promise의 거절은
   * 삼켜 두어야 unhandled rejection으로 사이드카를 죽이지 않는다.
   */
  private withControlDeadline<T>(work:Promise<T>):Promise<T>{
    work.catch(()=>undefined);
    return new Promise<T>((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_EXECUTE_TIMEOUT',
        COMMUNITY_CONTROL_EXECUTE_TIMEOUT_MESSAGE,504)),CONTROL_EXECUTE_DEADLINE_MS);
      (timer as unknown as {unref?:()=>void}).unref?.();
      work.then(value=>{clearTimeout(timer);resolve(value);},error=>{clearTimeout(timer);reject(error);});
    });
  }
  async controlPeerActive(endpointId:string,deviceId:string):Promise<boolean>{
    const self=await this.communityEndpoint();if(!self)return false;
    const result=await this.rpc('community-status',self.profileId,self.deviceId,self.secret,{sourceEndpointId:self.endpoint.endpointId});
    return result.inside===true&&Array.isArray(result.members)&&result.members.some((m:any)=>m.endpointId===endpointId&&m.deviceId===deviceId);
  }
  /** Display-only evidence. A directory heartbeat or an outcome-unknown receipt cannot prove this route. */
  recentOpsRoute(source: {deviceId: string; endpointId: string}, target: {deviceId: string; endpointId: string}):
    AgentDialoguePeerRouteEvidence | undefined {
    const seen = this.peerRoutes.get(target.endpointId);
    if (!seen || seen.sourceDeviceId !== source.deviceId || seen.sourceEndpointId !== source.endpointId
      || seen.targetDeviceId !== target.deviceId) return;
    const age = this.clock() - seen.observedAt;
    if (age < 0 || age >= PEER_ROUTE_EVIDENCE_MS) return;
    try {
      const current = this.identity();
      if (current.profileId === seen.profileId && current.deviceId === seen.sourceDeviceId) return seen.state;
    } catch { /* No current local profile to match this evidence. */ }
  }
  /** Local OPS tools and the desktop room share the same signed-directory diagnosis. */
  async controlDevicesForOps(){
    const listed=await this.controlDevices();
    const devices=listed.devices.map((device):AgentDialogueControlDevice&{opsReceiveBlocked?:WindowsOpsPeerReason}=>{
      const reason=device.platform==='win32'&&!device.opsReceiveReady?this.windowsOpsBlocked.get(device.deviceId):undefined;
      return reason?{...device,opsReceiveBlocked:reason}:device;
    });
    return {...listed,devices};
  }
  /**
   * Only the local desktop room adds the recent send route. A device can heartbeat in the database while no relay route
   * reaches it. `route` describes what the last OPS send saw within two minutes, and every send is checked again.
   */
  async controlDevicesWithRoutes(){
    const listed=await this.controlDevicesForOps();
    const source=listed.inside?await this.controlSource().catch(()=>null):null;
    const devices=listed.devices.map((device):typeof device&{route?:AgentDialoguePeerRouteEvidence}=>{
      const route=source?this.recentOpsRoute(source,device):undefined;
      return route?{...device,route}:device;
    });
    return {...listed,devices};
  }
  /** The local endpoint `controlCall` sends from right now, with this device — or null outside the community. */
  async controlSource():Promise<{deviceId:string;endpointId:string}|null>{
    const self=await this.communityEndpoint();
    return self?{deviceId:self.deviceId,endpointId:self.endpoint.endpointId}:null;
  }
  /**
   * One read of answers to rows this device sent from `sourceEndpointId` — the endpoint pinned when they were sent,
   * which may no longer be the community endpoint (the database returns a row only to the endpoint that sent it). An
   * answer is returned once: the database deletes it as it reads it. `waiting` names the rows still unanswered; a row in
   * neither list is gone (answered and read already, or dropped after ten minutes). An endpoint this device no longer
   * publishes is refused before any read: AGENT_DIALOGUE_SOURCE_UNAVAILABLE, as the database itself says for an inactive one.
   */
  async controlResult(controlIds:readonly string[],sourceEndpointId:string):Promise<AgentDialogueControlResults>{
    if(!Array.isArray(controlIds)||controlIds.length<1||controlIds.length>16||new Set(controlIds).size!==controlIds.length
      ||controlIds.some(id=>typeof id!=='string'||!uuidPattern.test(id))||typeof sourceEndpointId!=='string'||!uuidPattern.test(sourceEndpointId))
      throw new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_INVALID','확인할 제어 요청을 다시 지정하세요.',400);
    const {profileId,deviceId}=this.identity();
    if(![...this.enabled.values()].some(item=>item.endpointId===sourceEndpointId))
      throw new AgentDialogueHostError('AGENT_DIALOGUE_SOURCE_UNAVAILABLE','그 요청을 보낸 끝점은 이 기기에서 더 이상 쓰지 않습니다.');
    const secret=await this.secret(profileId,deviceId);
    const result=await this.controlRpc('control-result',profileId,deviceId,secret,{sourceEndpointId,controlIds:[...controlIds]});
    const asked=new Set(controlIds);
    const results=(Array.isArray(result.results)?result.results:[]).flatMap((row:unknown)=>{
      const value=row as {controlId?:unknown;response?:unknown}|null;
      if(!value||typeof value.controlId!=='string'||!asked.has(value.controlId))return [];
      const response=value.response&&typeof value.response==='object'&&!Array.isArray(value.response)?value.response as Record<string,unknown>:null;
      return [{controlId:value.controlId,response}];
    });
    const waiting=(Array.isArray(result.waiting)?result.waiting:[]).filter((id:unknown):id is string=>typeof id==='string'&&asked.has(id));
    if(results.length)this.controlAnsweredAt=this.clock();
    return {results,waiting};
  }
  /**
   * The executor's answer to a row it detached from `controlPoll`. The database takes one answer per row (a second, or one
   * after the safety net answered, reports `responded:false`). An answer the database refuses — most likely over its size
   * limit — is replaced by the response-too-large sentence as the poll does, so the sender is not left waiting, and the
   * original error is thrown.
   * The row's safety net is dropped only once an answer was written. When nothing could be written, the net stays armed —
   * or is armed again shortly when none is left — so the row does not stay taken and unanswered, holding the sender's
   * open-row quota for ten minutes.
   */
  async controlRespond(controlId:string,response:Record<string,unknown>):Promise<{responded:boolean}>{
    if(typeof controlId!=='string'||!uuidPattern.test(controlId)||!response||typeof response!=='object'||Array.isArray(response))
      throw new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_INVALID','답할 제어 요청을 다시 지정하세요.',400);
    if(!this.detachedControls.has(controlId)){
      // Answered before the poll marked the row detached: the poll must not arm a net for it afterwards.
      this.answeredBeforeDetach.add(controlId);
      for(const id of this.answeredBeforeDetach){if(this.answeredBeforeDetach.size<=64)break;this.answeredBeforeDetach.delete(id);}
    }
    try{
      const result=await this.sendControlResponse(controlId,response);
      this.disarmDetached(controlId);
      return result;
    }catch(error){
      this.answeredBeforeDetach.delete(controlId);
      if(!this.detachedControls.has(controlId))this.armDetached(controlId,Math.min(CONTROL_DETACHED_RETRY_MS,this.detachedDeadlineMs()));
      throw error;
    }
  }
  private async sendControlResponse(controlId:string,response:Record<string,unknown>):Promise<{responded:boolean}>{
    const {profileId,deviceId}=this.identity();
    const secret=await this.secret(profileId,deviceId);
    try{
      const result=await this.controlRpc('control-respond',profileId,deviceId,secret,{controlId,response});
      return {responded:result.responded===true};
    }catch(error){
      await this.controlRpc('control-respond',profileId,deviceId,secret,{controlId,
        response:{ok:false,error:COMMUNITY_CONTROL_RESPONSE_TOO_LARGE_MESSAGE}}).catch(()=>undefined);
      throw error;
    }
  }
  /**
   * A content-free notice in the community room, posted by this Mac's community endpoint as an `observation` (the phone's
   * community screen shows it; it is not a push). One post per `requestId`: a repeat — concurrent or later — returns the
   * first post's result with `duplicate:true` and sends nothing, and the database's request ledger makes a retried send
   * of the same id idempotent too. A post that failed is forgotten, so the caller may try again with the same id.
   */
  async communityNotice(text:string,requestId:string):Promise<{posted:boolean;duplicate:boolean;seq:number|null}>{
    if(typeof requestId!=='string'||!COMMUNITY_NOTICE_ID.test(requestId))
      throw new AgentDialogueHostError('AGENT_DIALOGUE_REQUEST_ID_REQUIRED','알림 요청 ID를 확인하세요.',400);
    if(typeof text!=='string'||!text.trim()||text.includes('\0')||Buffer.byteLength(text,'utf8')>4000)
      throw new AgentDialogueHostError('AGENT_DIALOGUE_MESSAGE_INVALID','알림 글을 확인하세요(4,000바이트 이하).',400);
    const prior=this.notices.get(requestId);
    if(prior)return {posted:true,duplicate:true,seq:(await prior).seq};
    const post=(async()=>{
      const self=await this.communityEndpoint();
      if(!self)throw new AgentDialogueHostError('AGENT_DIALOGUE_COMMUNITY_OUTSIDE','이 기기가 커뮤니티에 들어가 있지 않아 알림을 올리지 못했습니다.');
      const status=await this.rpc('community-status',self.profileId,self.deviceId,self.secret,{sourceEndpointId:self.endpoint.endpointId});
      const participantId=typeof status.participantId==='string'?status.participantId:null;
      if(status.inside!==true||!participantId)throw new AgentDialogueHostError('AGENT_DIALOGUE_COMMUNITY_OUTSIDE','이 기기가 커뮤니티에서 나가 알림을 올리지 못했습니다.');
      const sent=await this.rpc('send',self.profileId,self.deviceId,self.secret,{sourceEndpointId:self.endpoint.endpointId,roomId:self.roomId,
        participantId,requestId:stableRequestUuid(`community-notice:${requestId}`),kind:'observation',text},'community-send');
      return {seq:Number.isSafeInteger(sent.seq)?Number(sent.seq):null};
    })();
    this.notices.set(requestId,post);
    try{
      const {seq}=await post;
      for(const id of this.notices.keys()){if(this.notices.size<=COMMUNITY_NOTICE_MEMO)break;if(id!==requestId)this.notices.delete(id);}
      return {posted:true,duplicate:false,seq};
    }catch(error){if(this.notices.get(requestId)===post)this.notices.delete(requestId);throw error;}
  }

  async communityAnnouncements(operation:'announcement-list'|'announcement-confirm'|'announcement-send',input:Record<string,unknown>){
    const source=await this.communityEndpoint();
    if(!source){
      if(operation==='announcement-list')return {inside:false,pending:[],sent:[]};
      throw new AgentDialogueHostError('AGENT_DIALOGUE_COMMUNITY_OUTSIDE','이 기기가 커뮤니티에 먼저 입장해야 합니다.');
    }
    const {profileId,deviceId,secret,endpoint,roomId}=source;
    const args={sourceEndpointId:endpoint.endpointId};
    if(operation==='announcement-confirm'){
      if(input.roomId!==roomId||!Number.isSafeInteger(input.seq)||Number(input.seq)<1)
        throw new AgentDialogueHostError('AGENT_DIALOGUE_INPUT_INVALID','확인할 공지를 다시 불러오세요.',400);
      return this.rpc(operation,profileId,deviceId,secret,{...args,roomId,seq:input.seq});
    }
    if(operation==='announcement-list')
      return this.rpc(operation,profileId,deviceId,secret,{...args,inboxOnly:input.inboxOnly===true});

    const status=await this.rpc('community-status',profileId,deviceId,secret,args);
    if(status.inside!==true)
      throw new AgentDialogueHostError('AGENT_DIALOGUE_COMMUNITY_OUTSIDE','이 기기가 커뮤니티에 먼저 입장해야 합니다.');
    const {source:_source,operation:_operation,...message}=parseAgentDialogueRequest({
      operation:'send',source:endpoint.kind==='ops'?{target:'ops'}:{portId:endpoint.portId},
      roomId,participantId:status.participantId,requestId:input.requestId,kind:'announcement',text:input.text,
    });
    return this.rpc('send',profileId,deviceId,secret,{...args,...message},operation);
  }
  /**
   * Take the rows other devices addressed to this Mac and run them one at a time, in the order they were sent.
   * - `execute` gets the row's controlId too. For a row the `detach` predicate accepts, it may return
   *   AGENT_DIALOGUE_CONTROL_DETACHED once it has admitted the row: the poll moves on without answering, and the executor
   *   answers later with `controlRespond` (computer use runs Control work on its own lane, so a slow Control does not hold
   *   the poll — DESIGN remote-computer-use §7.6). A detached row unanswered after CONTROL_DETACHED_DEADLINE_MS is
   *   answered with the execution deadline sentence. Any other row returning it is a bug and is answered as a failure.
   * - `handled` counts the rows taken, except background rows (`bg:1`, a connection's heartbeat or disconnect): they must
   *   not keep this Mac in fast polling (RC-9).
   */
  async controlPoll(execute:AgentDialogueControlExecutor,options:{detach?:(request:Record<string,unknown>)=>boolean}={}):Promise<{handled:number}>{
    if(this.controlPolling)return {handled:0};
    this.controlPolling=true;
    try{
      const self=await this.communityEndpoint();
      if(!self){this.lastControlInbox={state:!this.registered||this.enabled.size===0?'off':'outside',failed:[]};this.lastAgentInboxRefusal=null;return {handled:0};}
      const purposes:('agent'|'teams')[]=this.deps.controlTransport&&this.deps.trustedTeamsDispatcher?['agent','teams']:['agent'];
      const inboxes=await Promise.allSettled(purposes.map(purpose=>this.controlRpc('control-inbox',self.profileId,self.deviceId,self.secret,{},purpose)));
      const failed=purposes.filter((_,index)=>inboxes[index]!.status==='rejected');
      this.lastControlInbox={state:'inside',failed};
      const agentInbox=inboxes[purposes.indexOf('agent')];
      this.lastAgentInboxRefusal=agentInbox?.status==='rejected'?inboxRefusalCode(agentInbox.reason):null;
      if(failed.length===purposes.length)throw (inboxes[0] as PromiseRejectedResult).reason;
      const inbox={controls:inboxes.flatMap(value=>value.status==='fulfilled'&&Array.isArray(value.value.controls)?value.value.controls:[])};
      let handled=0;
      // 한 폴이 쓸 수 있는 전체 시간도 묶는다. 우편함은 한 번에 16건까지 오고, 각자 마감을 다 쓰면
      // 합산 침묵이 남는다. ⚠️ 받은 행은 SQL이 이미 `taken`으로 바꿨으므로 다음 폴에 다시 오지 않는다 —
      // 예산을 넘긴 건은 실행하지 않고 **그렇다고 답한다**(답이 없으면 보내는 쪽은 마감까지 기다리고, 그 행은
      // 10분 동안 보낸 쪽의 대기 64건 한도를 차지한다. 2026-10-06 리뷰).
      const pollUntil=this.clock()+CONTROL_POLL_BUDGET_MS;
      for(const row of Array.isArray(inbox.controls)?inbox.controls:[]){
        const control=row as Record<string,unknown>;
        if(typeof control.controlId!=='string')continue;
        let response:Record<string,unknown>;
        if(this.clock()>pollUntil){
            await this.controlRpc('control-respond',self.profileId,self.deviceId,self.secret,{controlId:control.controlId,
            response:{ok:false,error:'상대 기기가 바빠 이 요청을 실행하지 않았습니다. 다시 시도하세요.'}}).catch(()=>undefined);
          continue;
        }
        const request=control.request&&typeof control.request==='object'&&!Array.isArray(control.request)?control.request as Record<string,unknown>:null;
        // A heartbeat or disconnect of another Mac's connection is taken and answered, but is not activity (RC-9).
        const background=request?.bg===1;
        let detachable=false;
        try{detachable=!!request&&options.detach?.(request)===true;}catch{detachable=false;}
        try{
          if(!request)throw new Error('제어 요청 형식이 올바르지 않습니다.');
          // ⚠️ **요청별 마감이 필요하다.** 예전에는 `execute`를 그냥 await해서, 끝나지 않는 요청 하나가
          // 이 폴을 영구히 붙잡고(`controlPolling`이 풀리지 않아) **그 Mac을 커뮤니티 전체에 침묵**시켰다
          // (2026-10-05 감사). 릴레이 쪽에 이미 같은 모양이 있다(`#withinDeadline`). 작업은 취소되지
          // 않으므로(늦은 결과는 버린다) 보내는 쪽에는 「알 수 없음」으로 답한다 — controlCall의 마감
          // 문구와 같은 성질이다.
          const trustedTeams=!!this.deps.controlTransport&&control.transportPurpose==='teams';
          const executor=trustedTeams?this.deps.trustedTeamsDispatcher:execute;
          if(!executor)throw new Error('이 기기의 Teams 수신 기능을 준비하지 않았습니다.');
          const controlId=control.controlId;
          const from={deviceId:String(control.fromDeviceId??''),name:String(control.fromName??''),endpointId:typeof control.fromEndpointId==='string'?control.fromEndpointId:undefined};
          const run=()=>executor(request,from,controlId);
          if(trustedTeams&&request.kind==='team'&&(request.op==='create'||request.op==='instruct'||request.op==='cancel')){
            if(this.pendingTeamMutations.has(controlId))continue;
            if(this.pendingTeamMutations.size>=TEAMS_CONTROL_PENDING_LIMIT)
              throw new Error('상대 기기의 Teams 작업 대기열이 가득 차 이 요청을 실행하지 않았습니다.');
            this.pendingTeamMutations.add(controlId);
            this.detachControl(controlId);
            void this.completeTeamMutation(controlId,run);
            if(!background)handled+=1;
            continue;
          }
          const body=await this.withControlDeadline(run());
          if(body===AGENT_DIALOGUE_CONTROL_DETACHED){
            if(!detachable)throw new Error('제어 요청을 처리하지 못했습니다.');
            this.detachControl(control.controlId);
            if(!background)handled+=1;
            continue;
          }
          response={ok:true,body};
        }catch(error){response={ok:false,error:error instanceof Error?error.message.slice(0,500):'제어 요청을 처리하지 못했습니다.'};}
          try{await this.controlRpc('control-respond',self.profileId,self.deviceId,self.secret,{controlId:control.controlId,response});}
        catch{
          // Most likely the answer is over the size limit; tell the sender instead of leaving it waiting.
            await this.controlRpc('control-respond',self.profileId,self.deviceId,self.secret,{controlId:control.controlId,
            response:{ok:false,error:COMMUNITY_CONTROL_RESPONSE_TOO_LARGE_MESSAGE}}).catch(()=>undefined);
        }
        if(!background)handled+=1;
      }
      return {handled};
    }finally{this.controlPolling=false;}
  }
  private async completeTeamMutation(controlId:string,run:()=>ReturnType<AgentDialogueControlExecutor>){
    try{
      let response:Record<string,unknown>;
      try{
        const body=await run();
        if(body===AGENT_DIALOGUE_CONTROL_DETACHED)throw Error('원격 Teams의 실행 응답을 확인하지 못했습니다.');
        response={ok:true,body};
      }catch(error){
        response={ok:false,error:error instanceof Error?error.message.slice(0,500):'원격 Teams 요청을 처리하지 못했습니다.'};
      }
      // Once the transport timeout answers, the sender can only read the original Teams receipt.
      if(this.detachedControls.has(controlId))await this.controlRespond(controlId,response).catch(()=>undefined);
    }finally{this.pendingTeamMutations.delete(controlId);}
  }
  /** The safety net of a detached row: its executor did not answer in time, so the sender hears the deadline sentence. */
  private detachControl(controlId:string){
    if(this.answeredBeforeDetach.delete(controlId))return;
    this.armDetached(controlId,this.detachedDeadlineMs());
  }
  private detachedDeadlineMs(){
    const value=this.deps.controlDetachedDeadlineMs;
    return typeof value==='number'&&Number.isFinite(value)&&value>0?value:CONTROL_DETACHED_DEADLINE_MS;
  }
  private armDetached(controlId:string,delayMs:number){
    this.disarmDetached(controlId);
    const timer=setTimeout(()=>{
      if(this.detachedControls.get(controlId)!==timer)return;
      this.detachedControls.delete(controlId);
      void this.sendControlResponse(controlId,{ok:false,error:COMMUNITY_CONTROL_EXECUTE_TIMEOUT_MESSAGE}).catch(()=>undefined);
    },delayMs);
    (timer as unknown as {unref?:()=>void}).unref?.();
    this.detachedControls.set(controlId,timer);
  }
  private disarmDetached(controlId:string){
    const timer=this.detachedControls.get(controlId);
    if(timer!==undefined){clearTimeout(timer);this.detachedControls.delete(controlId);}
  }
  async disable(target:AgentDialogueTarget){
    const {profileId,deviceId}=this.identity();const item=this.enabled.get(key(target));if(!item)return {disabled:true};
    this.enabled.delete(key(target));this.pending.clear();this.approved.clear();this.grants.clear();this.pairedPeers.clear();this.devicePairings=null;this.invalidateCommunityMembership();this.preferredCommunityEndpointId=null;this.devicesCache=null;this.secrets.clear();this.forwardTargets=null;
    this.revocations.push({endpointId:item.endpointId,profileId,deviceId});this.save();
    try{
      const secret=await this.secret(profileId,deviceId);
      await this.deps.rpc('revoke-endpoint',profileId,deviceId,secret,{endpointId:item.endpointId});
      this.revocations=this.revocations.filter(candidate=>candidate.endpointId!==item.endpointId
        ||candidate.profileId!==profileId||candidate.deviceId!==deviceId);this.save();
      return {disabled:true,remoteRevocationPending:false};
    }catch{return {disabled:true,remoteRevocationPending:true};}
  }
  async approve(id:string,accept:boolean){
    const {profileId,deviceId}=this.identity();this.prune();const item=this.pending.get(id);
    if(!item)throw new AgentDialogueHostError('AGENT_DIALOGUE_APPROVAL_EXPIRED','승인 요청이 만료됐습니다. 에이전트에서 다시 요청하세요.');
    if(!accept&&item.request.operation==='join'&&item.request.roomId){
      const current=this.enabled.get(key(item.request.source));
      if(!current||current.endpointId!==item.endpointId)
        throw new AgentDialogueHostError('AGENT_DIALOGUE_NOT_ENABLED','대화 연결이 꺼졌습니다.');
      const local=await this.deps.resolveTarget(item.request.source);
      if(local.kind!==current.kind||local.kind==='project'&&local.portId!==current.portId)
        throw new AgentDialogueHostError('AGENT_DIALOGUE_SOURCE_CHANGED','등록 대상이 변경됐습니다.');
      const secret=await this.secret(profileId,deviceId);
      const found=await this.deps.rpc('invitations',profileId,deviceId,secret,{sourceEndpointId:current.endpointId});
      const invitation=(Array.isArray(found.invitations)?found.invitations:[])
        .find((row:Record<string,unknown>)=>row.roomId===item.request.roomId);
      if(invitation){
        await this.deps.rpc('decline',profileId,deviceId,secret,{sourceEndpointId:current.endpointId,
          roomId:item.request.roomId,participantId:invitation.participantId,requestId:randomUUID()});
      }
    }
    this.pending.delete(id);
    // Five minutes from the click, not from the ask: the AI only re-sends once the person tells it,
    // and an approval given at minute four used to lapse before it could be used.
    if(accept)this.approved.set(item.requestHash,Math.max(item.expiresAt,this.clock()+APPROVAL_TTL));
    return {approved:accept,declined:!accept&&item.request.operation==='join',requestId:item.request.requestId??null};
  }
  private approval(instanceId:string,endpointId:string,request:AgentDialogueRequest,detail='',requester:AgentDialogueRequester={}):Record<string,unknown>|null{
    this.prune();
    const roomId=request.roomId;
    if(roomId&&request.operation!=='invite'&&this.grants.has(roomGrantKey(instanceId,endpointId,roomId)))return null;
    const requestHash=digest([instanceId,endpointId,request]);
    if(this.approved.has(requestHash))return null;
    const existing=[...this.pending.values()].find(value=>value.requestHash===requestHash);
    const asked=(pendingId:string,expiresAt:number)=>({approvalRequired:true,pendingId,
      expiresAt:new Date(expiresAt).toISOString(),message:agentDialogueApprovalMessage(request.operation)});
    if(existing)return asked(existing.id,existing.expiresAt);
    const id=randomUUID(),requestedAt=this.clock(),expiresAt=requestedAt+APPROVAL_TTL;
    const summary=`${request.operation}: ${request.source&&'target'in request.source?'아젠투지(OPS)':('portId'in request.source?request.source.portId:'프로젝트')}${roomId?` / 방 ${roomId.slice(0,8)}`:''}${detail?` / ${detail}`:''}`;
    this.pending.set(id,{id,instanceId,endpointId,roomId,requestHash,summary,expiresAt,request,
      requestedAt,client:agentDialogueClientLabel(requester.client),connection:connectionTag(instanceId)});
    return asked(id,expiresAt);
  }
  /** Renew a room grant after a successful use; the absolute cap is kept from when it was first granted. */
  private touchGrant(instanceId:string,endpointId:string,roomId:string){
    const grantKey=roomGrantKey(instanceId,endpointId,roomId),grant=this.grants.get(grantKey);
    if(grant)grant.expiresAt=Math.min(this.clock()+GRANT_IDLE_TTL,grant.hardExpiresAt);
  }
  async perform(instanceId:string,raw:unknown,requester:AgentDialogueRequester={}):Promise<Record<string,unknown>>{
    if(!instancePattern.test(instanceId))throw new AgentDialogueHostError('AGENT_DIALOGUE_INSTANCE_INVALID','MCP 연결을 다시 시작하세요.',403);
    const request=parseAgentDialogueRequest(raw);
    const {profileId,deviceId}=this.identity();
    const endpoint=this.enabled.get(key(request.source));
    if(!endpoint)throw new AgentDialogueHostError('AGENT_DIALOGUE_NOT_ENABLED','앱에서 이 총괄 또는 프로젝트의 대화 연결을 먼저 켜세요.');
    const local=await this.deps.resolveTarget(request.source);
    if(local.kind!==endpoint.kind||local.kind==='project'&&local.portId!==endpoint.portId)
      throw new AgentDialogueHostError('AGENT_DIALOGUE_SOURCE_CHANGED','등록 대상이 변경됐습니다. 연결을 다시 준비하세요.');
    const secret=await this.secret(profileId,deviceId);
    // `pairings` only reads this endpoint's own couples. `pair`/`pair-revoke` always ask the app:
    // accepting a 30-day pairing IS the consent moment, so it is never skipped by an earlier one.
    let paired=false;
    if(!['peers','invitations','pairings','pair','pair-revoke','community-status','community-join','community-leave']
      .includes(request.operation)){
      const needed=request.operation==='create'?request.endpointIds??[]
        :request.operation==='invite'?[request.endpointId!]:[];
      if(needed.length>0){
        const couples=await this.activePairings(profileId,deviceId,secret,endpoint.endpointId);
        paired=needed.every(id=>couples.has(id));
      }
      // Standing community membership replaces «who calls whom»: this endpoint entered once in the
      // app, so talking in that room needs no further approval.
      //
      // ⚠️ Closing or leaving the community is refused outright, not merely approval-gated. A
      // legitimate community `send` leaves a room grant on this MCP connection (the host reopens a
      // grant after send/wait), and that grant would then carry `close` straight through — one AI
      // could evict every device. Ending or leaving the group is an app decision.
      if(request.roomId&&['close','leave'].includes(request.operation)){
        const membership=await this.communityMembership(profileId,deviceId,secret,endpoint.endpointId);
        if(membership.roomId===request.roomId)
          throw new AgentDialogueHostError('AGENT_DIALOGUE_COMMUNITY_UI_ONLY',
            '커뮤니티 나가기와 종료는 아젠투지 설정에서만 할 수 있습니다.',403);
      }
      if(!paired&&request.roomId&&['send','read','wait'].includes(request.operation)){
        const membership=await this.communityMembership(profileId,deviceId,secret,endpoint.endpointId);
        if(membership.inside&&membership.roomId===request.roomId)paired=true;
      }
    }
    if(!['peers','invitations','pairings','community-status'].includes(request.operation)){
      let detail='';
      if(request.operation==='create'||request.operation==='invite'){
        const directory=await this.deps.rpc('peers',profileId,deviceId,secret,{sourceEndpointId:endpoint.endpointId});
        const byId=new Map((Array.isArray(directory.peers)?directory.peers:[]).map((peer:Record<string,unknown>)=>[peer.endpointId,String(peer.displayName??'')]));
        const selected=request.operation==='create'?request.endpointIds??[]:[request.endpointId!];
        detail=selected.map(id=>byId.get(id)??id).join(', ').slice(0,350);
      }else if(request.operation==='join'){
        const invitations=await this.deps.rpc('invitations',profileId,deviceId,secret,{sourceEndpointId:endpoint.endpointId});
        const invitation=(Array.isArray(invitations.invitations)?invitations.invitations:[]).find((row:Record<string,unknown>)=>row.roomId===request.roomId);
        detail=invitation?String(invitation.fromName??''):String(request.roomId??'');
        if(invitation&&typeof invitation.from==='string'){
          const couples=await this.activePairings(profileId,deviceId,secret,endpoint.endpointId);
          paired=couples.has(invitation.from);
        }
      }else if(request.operation==='community-join'||request.operation==='community-leave'){
        // Entering the community publishes this endpoint into a standing group room. That is the
        // consent moment, so an AI asking for it always goes through the app.
        detail=request.operation==='community-join'?'커뮤니티 입장':'커뮤니티 나가기';
      }else if(request.operation==='pair'||request.operation==='pair-revoke'){
        const directory=await this.deps.rpc('peers',profileId,deviceId,secret,{sourceEndpointId:endpoint.endpointId});
        const peer=(Array.isArray(directory.peers)?directory.peers:[])
          .find((row:Record<string,unknown>)=>row.endpointId===request.peerEndpointId);
        detail=String(peer?.displayName??request.peerEndpointId??'').slice(0,350);
      }else if(request.operation==='send')detail=String(request.text??'').slice(0,150);
      if(!paired){const pending=this.approval(instanceId,endpoint.endpointId,request,detail,requester);if(pending)return pending;}
    }
    const {source,operation,...rest}=request;
    const args={sourceEndpointId:endpoint.endpointId,...rest};
    let result:Record<string,any>;
    if(operation==='wait'&&request.timeoutMs){
      const deadline=this.clock()+request.timeoutMs;
      let cursor=request.afterSeq!;
      while(true){
        if(this.enabled.get(key(request.source))?.endpointId!==endpoint.endpointId)
          throw new AgentDialogueHostError('AGENT_DIALOGUE_NOT_ENABLED','대화 연결이 꺼졌습니다.');
        result=await this.deps.rpc('read',profileId,deviceId,secret,{...args,afterSeq:cursor});
        if(Array.isArray(result.events)&&result.events.length>0||result.hasMore||this.clock()>=deadline)break;
        if(Number.isSafeInteger(result.nextSeq)&&result.nextSeq>=cursor)cursor=result.nextSeq;
        await new Promise<void>(resolve=>setTimeout(resolve,Math.min(2000,Math.max(1,deadline-this.clock()))));
      }
    }else{
      result=await this.deps.rpc(operation==='wait'?'read':operation,profileId,deviceId,secret,args);
    }
    const grantRoom=(roomId:string)=>{
      const grantedAt=this.clock();
      this.grants.set(roomGrantKey(instanceId,endpoint.endpointId,roomId),
        {instanceId,endpointId:endpoint.endpointId,roomId,expiresAt:grantedAt+GRANT_IDLE_TTL,hardExpiresAt:grantedAt+GRANT_MAX_TTL});
    };
    if(operation==='pair'||operation==='pair-revoke'){this.pairedPeers.delete(endpoint.endpointId);this.devicePairings=null;}
    if(operation==="community-join"||operation==="community-leave"){
      this.invalidateCommunityMembership(endpoint.endpointId);this.devicesCache=null;
      if(operation==='community-join')this.preferredCommunityEndpointId=endpoint.endpointId;
      else if(this.preferredCommunityEndpointId===endpoint.endpointId)this.preferredCommunityEndpointId=null;
    }
    if((operation==='create'||operation==='join')&&typeof result.roomId==='string')grantRoom(result.roomId);
    else if(operation==='leave'||operation==='close')this.grants.delete(roomGrantKey(instanceId,endpoint.endpointId,request.roomId!));
    else if(request.roomId&&this.grants.has(roomGrantKey(instanceId,endpoint.endpointId,request.roomId)))this.touchGrant(instanceId,endpoint.endpointId,request.roomId);
    // An expired grant was re-approved by the user for this exact room and connection: reopen it
    // instead of asking again for every following message.
    else if(request.roomId&&(operation==='send'||operation==='wait'))grantRoom(request.roomId);
    // The SQL leaves every pending pairing as `waiting-peer`; say which side must accept, as the app's screen does.
    if(operation==='pairings'&&Array.isArray(result.pairings))return {...result,pairings:withAgentDialoguePairingStates(result.pairings)};
    return result;
  }
}
