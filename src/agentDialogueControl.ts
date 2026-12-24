// Type only: agentDialogueHost imports this module, so a value import would be a cycle.
import type {AGENT_DIALOGUE_CONTROL_DETACHED} from './agentDialogueHost';
import {COMPUTER_USE_REMOTE_ERRORS,COMPUTER_USE_REMOTE_KIND} from './computerUseRemoteProtocol';
import {REMOTE_HISTORY_COMMUNITY_REFUSAL,isRemoteHistoryAction} from './workroomHistoryRemoteProtocol';
import {WORKROOM_ATTACH_COMMUNITY_REFUSAL,isWorkroomAttachAction} from './workroomRemoteAttachmentProtocol';
import {WORKROOM_EFFORT_COMMUNITY_REFUSAL} from './workroomEffortView';
import {TESTER_SHARD_KIND} from './testerShardProtocol';
import {OPS_REQUEST_UNSUPPORTED_MESSAGE} from './opsRequestProtocol';
import {WORKROOM_PEER_APPROVAL_CONTROL_KIND} from './workroomPeerApprovalRelay';
import {IOS_REMOTE_KIND,IOS_REMOTE_RECEIVER_UNSUPPORTED_SENTENCE} from './iosAutomationRemoteProtocol';
/**
 * Device control between community members: what a Mac does with a request another Mac in the same
 * community addressed to it. Entering the community is the consent (the user chose «joined means
 * controllable» on 2026-10-05), so a request runs with the same power as this Mac's own Workroom —
 * but only the Workroom: terminal sessions, `workroom.*` actions, explicit OPS task admission/status and a tester
 * shard (the project's own manifest checks at a pushed commit, src/testerShardHost.ts).
 * OPS tasks use the receiver's configured AI and permission mode, with their own result capability. The raw shared shell and every
 * other local API stay out of reach.
 */
export const AGENT_DIALOGUE_CONTROL_TERMINAL_OPERATIONS=['list','start','read','input','resize','close','submission'] as const;
/** What a receiver says to anything outside the Workroom terminal. Shared so a sender can recognise it exactly:
 *  receivers up to v791 advertise terminal-submission-v1 on `list` but answer `submission` with this sentence. */
import {COMMUNITY_CONTROL_FEATURE_OFF_ERROR,COMMUNITY_CONTROL_TERMINAL_ONLY_ERROR,COMMUNITY_CONTROL_UNKNOWN_KIND_ERROR} from './communityControlFailureText';
export {COMMUNITY_CONTROL_FEATURE_OFF_ERROR,COMMUNITY_CONTROL_TERMINAL_ONLY_ERROR,COMMUNITY_CONTROL_UNKNOWN_KIND_ERROR} from './communityControlFailureText';
/**
 * Every kind this build's executor understands. Anything else gets the unknown-kind sentence («that Mac is outdated»);
 * a kind here that the receiver turned off gets COMMUNITY_CONTROL_FEATURE_OFF_ERROR instead (C7). Teams rows never reach
 * this executor: they go to the trusted Teams dispatcher.
 */
export const COMMUNITY_CONTROL_KINDS=['projects','terminal','ops-request',TESTER_SHARD_KIND,COMPUTER_USE_REMOTE_KIND,WORKROOM_PEER_APPROVAL_CONTROL_KIND,IOS_REMOTE_KIND] as const;
const communityControlKinds:ReadonlySet<string>=new Set(COMMUNITY_CONTROL_KINDS);
/** Submission receipts from another device are kept apart from this Mac's own ('local') receipts. Host-only: it
 *  is passed beside the request, never on the wire. */
export const COMMUNITY_CONTROL_RECEIPT_OWNER='community';
export interface CommunityControlTerminalOptions {receiptOwner:string}
/** One namespace per sending endpoint, so two Macs driving this one never read each other's receipts. The
 *  endpoint is the authenticated sender the control channel recorded, not anything in the request body. */
export function communityReceiptOwner(endpointId:string|undefined):string{
  return typeof endpointId==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(endpointId)
    ?`${COMMUNITY_CONTROL_RECEIPT_OWNER}:${endpointId.toLowerCase()}`:COMMUNITY_CONTROL_RECEIPT_OWNER;
}

export interface CommunityControlProjects {
  projects:{targetId:string;projectTargetId?:string;label:string;scope?:'main'|'worktree';worktreeCapable?:boolean;useServices?:string[]}[];
  opsTargetId:string|null;
  deviceName:string;
  windowsWorkroomReady?:true;
}
/** The sending device as the mailbox recorded the row (never the request body's claim). */
export interface CommunityControlFrom {deviceId:string;name:string;endpointId?:string}
/** What a `computer-use` row may return instead of an answer: it was handed to the receiving host's own lane. */
export type CommunityControlDetached=typeof AGENT_DIALOGUE_CONTROL_DETACHED;
export interface CommunityControlExecutorDependencies {
  terminal(body:Record<string,unknown>,options:CommunityControlTerminalOptions):Promise<unknown>;
  workspace(body:Record<string,unknown>,options?:CommunityControlTerminalOptions):Promise<unknown>;
  projects():Promise<CommunityControlProjects>;
  /** Only Windows installs provide this check. Database fallback must never receive their Workroom requests. */
  windowsWorkroomReady?():boolean;
  opsRequest?(request:Record<string,unknown>,from:CommunityControlFrom):Promise<unknown>;
  /**
   * The 업무 스레드 a worker opened for the sender's task (`{kind:'ops-request',operation:'threads'}`), answered as
   * `{requestId,threads}` and never inside a receipt. Without it the command gets the unsupported-request answer, which
   * the sender reads as «no threads here» (what a Mac before threads answers as well).
   */
  opsThreads?(request:Record<string,unknown>,from:CommunityControlFrom):Promise<{requestId:string;threads:unknown[]}>;
  /** Another community Mac's share of a tester run (src/testerShardHost.ts): admission or status only, never an AI. */
  testerShard?(request:Record<string,unknown>,from:CommunityControlFrom):Promise<unknown>;
  workroomPeerApproval?(request:Record<string,unknown>,from:CommunityControlFrom):Promise<{body:unknown}>;
  /**
   * Another of the owner's Macs driving this Mac's USB iPhone through its kept-alive WDA (src/iosAutomationRemoteHost.ts).
   * Its own gates (membership, the person's switch, the requestId ledger) answer inside the reply; absent on a Mac that
   * cannot receive (Windows, a source server), which says so with its own sentence, never the unknown-kind one.
   */
  iosRemote?(request:Record<string,unknown>,from:CommunityControlFrom):Promise<unknown>;
  /**
   * Computer use from another Mac (src/computerUseRemoteHost.ts). It answers hello, part, heartbeat, disconnect and
   * receipt at once and may hand a `call` row to its lane (CommunityControlDetached), answering it later through the
   * mailbox's controlRespond — pass `communityControlDetachable` as the poll's `detach`.
   */
  computerUse?(request:Record<string,unknown>,from:CommunityControlFrom,controlId:string):Promise<Record<string,unknown>|CommunityControlDetached>;
  /**
   * A kind this Mac knows but whose feature the person turned off here (C7): answered with
   * COMMUNITY_CONTROL_FEATURE_OFF_ERROR before anything runs. Not asked for `computer-use`, whose refusals are part of its
   * own protocol (COMPUTER_USE_REMOTE_ERRORS). A throw counts as off.
   */
  featureOff?(kind:string):boolean;
}
/** The executor; it returns CommunityControlDetached only when its dependencies include `computerUse`. */
export type CommunityControlExecutor<D extends CommunityControlExecutorDependencies=CommunityControlExecutorDependencies>=
  (request:Record<string,unknown>,from?:CommunityControlFrom,controlId?:string)
    =>Promise<Record<string,unknown>|('computerUse' extends keyof D?CommunityControlDetached:never)>;
const deviceIdPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The poll's `detach` predicate: only a computer-use `call` may be answered after the poll moved on (§7.5-§7.6). */
export function communityControlDetachable(request:Record<string,unknown>):boolean{
  return request?.kind===COMPUTER_USE_REMOTE_KIND&&request.op==='call';
}

export function createCommunityControlExecutor<D extends CommunityControlExecutorDependencies>(deps:D):CommunityControlExecutor<D>{
  const execute=async(request:Record<string,unknown>,from?:CommunityControlFrom,controlId?:string):Promise<Record<string,unknown>|CommunityControlDetached>=>{
    const kind=request.kind;
    if(typeof kind!=='string'||!communityControlKinds.has(kind))throw new Error(COMMUNITY_CONTROL_UNKNOWN_KIND_ERROR);
    if(kind!==COMPUTER_USE_REMOTE_KIND&&deps.featureOff){
      let off=true;
      try{off=deps.featureOff(kind)!==false;}catch{off=true;}
      if(off)throw new Error(COMMUNITY_CONTROL_FEATURE_OFF_ERROR);
    }
    if(request.kind===COMPUTER_USE_REMOTE_KIND){
      // A Mac that cannot receive (an older build path, Windows, a server that is not the bundled sidecar) says so with the
      // fixed sentence the sender reads as REMOTE_UNSUPPORTED, never the unknown-kind sentence (that one means outdated).
      if(!deps.computerUse)throw new Error(COMPUTER_USE_REMOTE_ERRORS.REMOTE_UNSUPPORTED.message);
      // The sending device is the mailbox's record; without it (or without the row to answer) nothing is decrypted.
      if(!from||typeof from.deviceId!=='string'||!deviceIdPattern.test(from.deviceId)||typeof controlId!=='string'||!controlId)
        throw new Error(COMPUTER_USE_REMOTE_ERRORS.REMOTE_BAD_REQUEST.message);
      return deps.computerUse(request,from,controlId);
    }
    if(request.kind==='ops-request'){
      if(!deps.opsRequest||!from?.endpointId)throw new Error('이 기기의 OPS 작업 수신 기능을 확인하세요.');
      if(request.operation==='threads'){
        if(!deps.opsThreads)throw new Error(OPS_REQUEST_UNSUPPORTED_MESSAGE);
        const {requestId,threads}=await deps.opsThreads(request,from);return {requestId,threads};
      }
      return {receipt:await deps.opsRequest(request,from)};
    }
    if(request.kind===TESTER_SHARD_KIND){
      // Not the unknown-kind sentence: that one tells the sender this Mac is outdated, which it is not.
      if(!deps.testerShard||!from?.endpointId)throw new Error('이 기기는 다른 기기의 테스트 실행을 받지 않습니다.');
      return {receipt:await deps.testerShard(request,from)};
    }
    if(kind===IOS_REMOTE_KIND){
      if(!deps.iosRemote||!from?.endpointId)throw new Error(IOS_REMOTE_RECEIVER_UNSUPPORTED_SENTENCE);
      return {iosRemote:await deps.iosRemote(request,from)};
    }
    if (kind === WORKROOM_PEER_APPROVAL_CONTROL_KIND) {
      if (!deps.workroomPeerApproval || !from?.endpointId) throw new Error(COMMUNITY_CONTROL_FEATURE_OFF_ERROR);
      return deps.workroomPeerApproval(request, from);
    }
    if(request.kind==='projects'||request.kind==='terminal'){
      if(deps.windowsWorkroomReady&&!deps.windowsWorkroomReady())
        throw new Error('이 Windows PC에서 서명된 커뮤니티 연결과 워크룸 실행 환경을 확인하세요.');
    }
    if(request.kind==='projects'&&Object.keys(request).length===1)return {
      ...await deps.projects(),...(deps.windowsWorkroomReady?{windowsWorkroomReady:true}:{}),
    };
    // A known kind with fields this build does not know (a newer sender): this Mac is the older one, so the same sentence.
    if(request.kind!=='terminal'||Object.keys(request).some(key=>key!=='kind'&&key!=='body'))
      throw new Error(COMMUNITY_CONTROL_UNKNOWN_KIND_ERROR);
    const body=request.body;
    if(!body||typeof body!=='object'||Array.isArray(body))throw new Error('기기 제어 요청 형식이 올바르지 않습니다.');
    const operation=(body as Record<string,unknown>).operation;
    if(operation==='workspace'){
      // Conversation history is granted per phone in the Mac dialog. Community membership is not that grant, so it is
      // refused here even though its names sit outside `workroom.` (the receiver's workspace path refuses them too).
      const workspace=(body as Record<string,unknown>).workspace as Record<string,unknown>|undefined;
      if(workspace&&typeof workspace==='object'&&isRemoteHistoryAction(workspace.action))throw new Error(REMOTE_HISTORY_COMMUNITY_REFUSAL);
      // Phone attachments (w13) belong to the Mac the phone is connected to; its ids mean nothing here. Defence in depth:
      // the receiver's workspace path runs only `workroom.*` actions.
      if(workspace&&typeof workspace==='object'&&isWorkroomAttachAction(workspace.action))throw new Error(WORKROOM_ATTACH_COMMUNITY_REFUSAL);
      // 「에포트 자동」 (w16) is this Mac's own setting: another device may read it, never change it — like bypass, which a
      // community peer cannot ask for either.
      if(workspace&&typeof workspace==='object'&&workspace.action==='workroom.effort'&&(workspace.set!==undefined||workspace.mode!==undefined||workspace.raise!==undefined))throw new Error(WORKROOM_EFFORT_COMMUNITY_REFUSAL);
      return {result:await deps.workspace(body as Record<string,unknown>,{receiptOwner:communityReceiptOwner(from?.endpointId)})};
    }
    if(typeof operation!=='string'||!(AGENT_DIALOGUE_CONTROL_TERMINAL_OPERATIONS as readonly string[]).includes(operation))
      throw new Error(COMMUNITY_CONTROL_TERMINAL_ONLY_ERROR);
    // A request from another device never raises privileges here: no permission bypass, no resume of a
    // session it did not see start. A phone forwarding through another Mac holds only that Mac's grant,
    // and this keeps it from turning into a bypassed CLI on this one (2026-10-06 review).
    const b=body as Record<string,unknown>;
    // Checked on every operation, not only `start`: a field that is meaningless today must not become a way in later.
    if(b.bypassPermissions===true||b.resumeFrom!==undefined)
      throw new Error('다른 기기에서는 권한 우회나 다시 시작으로 세션을 열 수 없습니다. 세션을 열 기기 앞에서 직접 여세요.');
    // 「Hermes · Claude/Codex」 (wr-start-choice) is chosen on the phone's own Mac only; the service refuses it without an authority too.
    if(b.hermesVariant!==undefined)throw new Error('Hermes · Claude/Codex는 연결한 Mac에서 여는 새 작업에서만 고릅니다.');
    return {result:await deps.terminal(b,{receiptOwner:communityReceiptOwner(from?.endpointId)})};
  };
  return execute as CommunityControlExecutor<D>;
}

/** Fast while another Mac is driving this one, slow otherwise. The idle cost is one inbox read per
 *  three seconds, and only on a Mac that has entered the community. */
export const COMMUNITY_CONTROL_ACTIVE_POLL_MS=600;
export const COMMUNITY_CONTROL_IDLE_POLL_MS=3_000;
export const COMMUNITY_CONTROL_ACTIVE_WINDOW_MS=90_000;
export function communityControlPollDelay(lastHandledAt:number|null,now:number):number{
  return lastHandledAt!==null&&now-lastHandledAt<COMMUNITY_CONTROL_ACTIVE_WINDOW_MS
    ?COMMUNITY_CONTROL_ACTIVE_POLL_MS:COMMUNITY_CONTROL_IDLE_POLL_MS;
}

export type CommunityControlInboxNote={state:'unknown'|'off'|'outside'|'inside';failed:readonly string[];via?:'relay'|'database'}|{error:string;message:string};
/**
 * The sidecar's one log line when this Mac's community control inbox changes state, or null (2026-11-08: 1호 took no
 * other Mac's request for minutes and its log, even with DEBUG_PORTMGR, said nothing). Keyed on the state and error code
 * only, so a message with changing details does not repeat every poll. The first `inside` on the relay is a normal start
 * and stays quiet — on the database it is said, since relay senders never reach it; `unknown` (a poll skipped while
 * another runs) says nothing new.
 */
export function communityControlInboxLog(previousKey:string|null,note:CommunityControlInboxNote):{key:string|null;line:string|null}{
  if(!('error' in note)&&note.state==='unknown')return {key:previousKey,line:null};
  const database=!('error' in note)&&note.via==='database';
  const key='error' in note?`error:${note.error}`:`${note.state}:${note.failed.join(',')}${database?':database':''}`;
  if(key===previousKey||previousKey===null&&key==='inside:')return {key,line:null};
  const detail=(text:string)=>text.replace(/\s+/g,' ').trim().slice(0,160);
  const text='error' in note?`우편함을 읽지 못해 다른 Mac의 요청을 받지 못합니다 — ${note.error}${note.message?` ${detail(note.message)}`:''}`
    :note.state==='off'?'이 Mac의 대화 끝점이 꺼져 있어 다른 Mac의 요청을 받지 않습니다'
    :note.state==='outside'?'이 Mac의 끝점이 커뮤니티 방 안에 없어 다른 Mac의 요청을 받지 않습니다 — 아젠투지 설정에서 커뮤니티 입장을 확인하세요'
    :database?'데이터베이스 우편함만 읽습니다 — 이 사이드카는 Control 연결 없이 시작돼, 인증 우편함으로 온 다른 Mac의 요청은 여기 닿지 않습니다'
    :note.failed.length?`다른 Mac의 요청을 받지만 ${note.failed.join('·')} 우편함은 읽지 못했습니다`
    :'다른 Mac의 요청을 다시 받습니다';
  return {key,line:`[AgentDialogue] 제어 우편함: ${text}`};
}

/**
 * Arrival times of other Macs' requests, by control ID (Tailscale design C5): kept from the moment the transport stores
 * the row until the poller takes it, so the sidecar can say how long each stretch took. Bounded, since a row of another
 * purpose or from a refused peer is never taken here.
 */
export interface CommunityControlArrival {route:'relay'|'direct';sentAgoMs:number;seenAt:number}
export const COMMUNITY_CONTROL_ARRIVALS_LIMIT=64;
export class CommunityControlArrivals {
  private rows=new Map<string,CommunityControlArrival>();
  note(note:{controlId:string;route:'relay'|'direct';sentAgoMs:number},seenAt:number):void{
    this.rows.delete(note.controlId);
    while(this.rows.size>=COMMUNITY_CONTROL_ARRIVALS_LIMIT)this.rows.delete(this.rows.keys().next().value!);
    this.rows.set(note.controlId,{route:note.route,sentAgoMs:note.sentAgoMs,seenAt});
  }
  take(controlId:string):CommunityControlArrival|undefined{
    const row=this.rows.get(controlId);this.rows.delete(controlId);return row;
  }
  get size():number{return this.rows.size;}
}

/** The terminal operations a person waits on. Reads, lists and resizes repeat while a screen is open and say nothing. */
const SEGMENT_TERMINAL_OPERATIONS:ReadonlySet<string>=new Set(['start','input','submission','close']);
/**
 * Which requests get a timing line, as a fixed label, or null: Workroom start/input/submission/close, an OPS submission
 * and a tester shard. Computer use, heartbeats (`bg:1`), reads and status checks are frequent and are never logged.
 */
export function communityControlSegmentLabel(request:Record<string,unknown>):string|null{
  if(request.bg===1)return null;
  if(request.kind==='ops-request')return request.operation==='submit'?'ops-request.submit':null;
  if(request.kind===TESTER_SHARD_KIND)return 'tester-shard';
  if(request.kind!=='terminal')return null;
  const body=request.body;
  const operation=body&&typeof body==='object'&&!Array.isArray(body)?(body as Record<string,unknown>).operation:undefined;
  return typeof operation==='string'&&SEGMENT_TERMINAL_OPERATIONS.has(operation)?`terminal.${operation}`:null;
}
/**
 * One line per request a person waits on (C5, DESIGN §4.2-5): sent → stored here → taken by the poller → executed, and
 * by which route. No content, device or ID. The first stretch uses the sender's clock, so it holds the clocks' difference.
 */
export function communityControlSegmentLine(label:string,arrival:CommunityControlArrival,pickedAt:number,answeredAt:number):string{
  const ms=(value:number)=>`${Math.round(value)}ms`;
  return `[AgentDialogue] 제어 구간 ${label} (${arrival.route}): 보냄→받음 ${ms(arrival.sentAgoMs)}(두 기기 시계) · 받음→꺼냄 ${ms(pickedAt-arrival.seenAt)} · 꺼냄→실행 끝 ${ms(answeredAt-pickedAt)}`;
}
