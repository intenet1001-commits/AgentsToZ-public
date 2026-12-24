/**
 * Why a Windows PC cannot take OPS work yet, and the steps that open it (2026-12-06).
 *
 * Two sides read the same steps:
 * - **peer** — a Mac's 「아젠투지 대화」 window looking at a Windows PC in the community. The reason is what this Mac's own
 *   authenticated transport saw when it checked that PC against the signed OPS directory (agentDialogueHost
 *   `addWindowsAgentReadiness`). It is a bounded code, never an ID, a key or a native message.
 * - **self** — the Windows install itself (`windowsNativeTransportMissing` and friends): why this install cannot receive.
 *
 * The dot in a device list is the app's heartbeat in the database: the app is running. The badge is whether it can take work.
 * A heartbeat is never OPS readiness — only the signed directory check opens a Windows PC.
 *
 * Browser-safe: no node imports. The phone DTO never carries any of this.
 */

export const WINDOWS_OPS_PEER_REASONS=['not-approved','this-mac-unlinked','this-mac-unauthorized','check-unavailable','project-only'] as const;
/**
 * - `not-approved`: the signed directory was read and that PC is not in it as an OPS receiver.
 * - `this-mac-unlinked`: this Mac runs without an authenticated community transport (a source run, or the installed app started
 *   without its Control link), so it cannot check.
 * - `this-mac-unauthorized`: this Mac's own community authorization did not hold when it checked, or the issuer refused it.
 * - `check-unavailable`: the directory or the issuer could not be reached just now.
 * - `project-only`: the PC is approved in the signed directory, but it published only projects to the community, not its OPS.
 */
export type WindowsOpsPeerReason=typeof WINDOWS_OPS_PEER_REASONS[number];
export function windowsOpsPeerReason(value:unknown):WindowsOpsPeerReason|undefined{
  return typeof value==='string'&&(WINDOWS_OPS_PEER_REASONS as readonly string[]).includes(value)?value as WindowsOpsPeerReason:undefined;
}
/**
 * The reason for a failed directory check, from the transport's error code only (AuthenticatedCommunityError.code). Its own
 * component stage (identity, authorization) refusing means this Mac, and so does the issuer refusing this Mac's signed request
 * (`COMMUNITY_ACCESS_REFUSED`: a settled gate, not a reach problem — waiting does not change it); the directory, issuer or relay
 * not answering means the check could not be made. Anything uncoded is the latter.
 */
export function windowsOpsPeerReasonFromError(error:unknown):WindowsOpsPeerReason{
  const code=error&&typeof error==='object'&&typeof (error as {code?:unknown}).code==='string'?(error as {code:string}).code:'';
  if(code==='COMMUNITY_COMPONENT_DIRECTORY_UNAVAILABLE'||code==='COMMUNITY_COMPONENT_PEER_UNAVAILABLE')return 'check-unavailable';
  if(code.startsWith('COMMUNITY_COMPONENT_')||code==='COMMUNITY_ACCESS_REFUSED')return 'this-mac-unauthorized';
  return 'check-unavailable';
}

export const WINDOWS_OPS_SELF_REASONS=['source-run','unsigned-build','per-user-install','authority-missing','link-lost','not-enrolled',
  'local-off','console-refused','registration-unconfirmed','check-unavailable','not-in-community'] as const;
/**
 * - `source-run`: a source or worktree server, not the installed app (the same rule as on a Mac).
 * - `unsigned-build`: built without the signed Main's publisher pin (`mainPublisherSha256`), so no private link can be verified.
 * - `per-user-install`: the pin is there but the running Main was not verified as the signed per-machine install
 *   (`%ProgramFiles%\AgentsToZ_byCS\app.exe`) — a per-user install, or Main did not offer the link.
 * - `authority-missing`: the signed Main answered, but the AgentsToZ community authority service is not there to answer.
 * - `link-lost`: the private link to Main was open and closed (whenever it closed); it comes back only when the app is reopened.
 * The rest come from the OPS mailbox read, by the refusal's code (`windowsOpsAgentRefusalReason`), never by the purpose alone:
 * - `not-enrolled`: the community refused this PC's OPS mailbox because it is not registered or not approved for it.
 * - `local-off`: this PC's community connection was turned off here; a new registration request and approval turn it back on.
 * - `console-refused`: the authority service did not sign — it refuses a locked, disconnected or remote-desktop console session.
 * - `registration-unconfirmed`: the issuer or relay refused this PC's request, or its stored registration did not check out.
 * - `check-unavailable` (receive `unknown`): the mailbox could not be read just now — the network, relay or issuer did not answer.
 * - `not-in-community`: this PC has not entered the community (no endpoint on, or not inside), so its mailbox is never read.
 */
export type WindowsOpsSelfReason=typeof WINDOWS_OPS_SELF_REASONS[number];
export function windowsOpsSelfReason(value:unknown):WindowsOpsSelfReason|undefined{
  return typeof value==='string'&&(WINDOWS_OPS_SELF_REASONS as readonly string[]).includes(value)?value as WindowsOpsSelfReason:undefined;
}

/**
 * Whether the inherited Main link is open now (2026-12-06 review F2): `available` turns false whenever the link closes —
 * transport lost, parent ended, Main changed, a dispose — not only when its first exchange is refused.
 */
export function windowsMainLinkOpen(link:{readonly available:boolean}|null|undefined):boolean{return link?.available===true;}
/** What the sidecar knows of its Windows Main link (windowsMainPipe.ts). */
export type WindowsCommunityLinkState='not-windows'|'unsigned-build'|'no-pipe'|'unverified'|'authority-unavailable'|'link-lost'|'linked';
export function windowsCommunityLinkState(input:{platform:string;pinCompiled:boolean;pipeOffered:boolean;linkOpened:boolean;linked:boolean;authorityUnavailable:boolean}):WindowsCommunityLinkState{
  if(input.platform!=='win32')return 'not-windows';
  if(!input.pinCompiled)return 'unsigned-build';
  if(!input.pipeOffered)return 'no-pipe';
  if(!input.linkOpened)return 'unverified';
  if(!input.linked)return 'link-lost';
  return input.authorityUnavailable?'authority-unavailable':'linked';
}

export interface WindowsOpsSelfStatus {receive:'ready'|'blocked'|'unknown';reason?:WindowsOpsSelfReason}
const AGENT_REFUSAL_REASON:Readonly<Record<string,WindowsOpsSelfReason>>={
  COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED:'not-enrolled',COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED:'not-enrolled',
  COMMUNITY_COMPONENT_NOT_AUTHORIZED:'not-enrolled',
  COMMUNITY_COMPONENT_LOCAL_OFF:'local-off',
  // The Windows authority answers a locked or non-console session with `screen-locked`, which reaches the sidecar as Control's
  // refusal (`COMMUNITY_COMPONENT_REFUSED`, its native code kept only for the log) — the code cannot tell them apart.
  COMMUNITY_COMPONENT_SCREEN_LOCKED:'console-refused',COMMUNITY_COMPONENT_REFUSED:'console-refused',
  COMMUNITY_COMPONENT_SIGNATURE_REFUSED:'console-refused',
  COMMUNITY_COMPONENT_MAIN_UNVERIFIED:'link-lost',
  COMMUNITY_ACCESS_REFUSED:'registration-unconfirmed',COMMUNITY_RELAY_TICKET_REFUSED:'registration-unconfirmed',
  COMMUNITY_COMPONENT_CONTEXT_INVALID:'registration-unconfirmed',COMMUNITY_COMPONENT_IDENTITY_CHANGED:'registration-unconfirmed',
  COMMUNITY_COMPONENT_IDENTITY_MISMATCH:'registration-unconfirmed',COMMUNITY_COMPONENT_STORE_UNREADABLE:'registration-unconfirmed',
};
/**
 * Why the last OPS mailbox read was refused, from its code alone (agentDialogueHost `controlAgentInboxRefusal`). A relay or issuer
 * outage, an unknown code or none is `check-unavailable`: a refusal is never read as 「not enrolled」 unless its code says so.
 */
export function windowsOpsAgentRefusalReason(code:string|null|undefined):WindowsOpsSelfReason{
  return typeof code==='string'&&Object.prototype.hasOwnProperty.call(AGENT_REFUSAL_REASON,code)?AGENT_REFUSAL_REASON[code]!:'check-unavailable';
}
/**
 * This Windows install's own answer to 「can I take OPS work」. Null off Windows. `ready` only when the installed app's OPS
 * runs over a linked transport whose OPS mailbox was read; `unknown` while the mailbox has not been read yet, or when it could
 * not be read just now (`check-unavailable`). `agentRefusal` is the code of the last refused OPS mailbox read.
 */
export function windowsOpsSelfStatus(input:{platform:string;opsAllowed:boolean;link:WindowsCommunityLinkState;transport:boolean;
  inbox:{state:'unknown'|'off'|'outside'|'inside';failed:readonly string[];agentRefusal?:string|null}}):WindowsOpsSelfStatus|null{
  if(input.platform!=='win32'||input.link==='not-windows')return null;
  if(!input.opsAllowed)return {receive:'blocked',reason:'source-run'};
  switch(input.link){
    case 'unsigned-build':return {receive:'blocked',reason:'unsigned-build'};
    case 'no-pipe':case 'unverified':return {receive:'blocked',reason:'per-user-install'};
    case 'link-lost':return {receive:'blocked',reason:'link-lost'};
  }
  if(!input.transport)return {receive:'blocked',reason:'per-user-install'};
  const agentRead=input.inbox.state==='inside'&&!input.inbox.failed.includes('agent');
  // The first context answer said the authority service was missing; an OPS mailbox read since then says it answers now.
  if(agentRead)return {receive:'ready'};
  if(input.link==='authority-unavailable')return {receive:'blocked',reason:'authority-missing'};
  if(input.inbox.state==='inside'){
    const reason=windowsOpsAgentRefusalReason(input.inbox.agentRefusal);
    return {receive:reason==='check-unavailable'?'unknown':'blocked',reason};
  }
  // Not in the community: the mailbox is never read, so waiting and checking again changes nothing (review F3).
  if(input.inbox.state==='off'||input.inbox.state==='outside')return {receive:'blocked',reason:'not-in-community'};
  return {receive:'unknown'};
}

/** The ordered steps that let a Windows PC take OPS work. `peer` reads them from another device (「그 PC」), `self` on the PC. */
export function windowsOpsReceiveSteps(side:'peer'|'self'):readonly string[]{
  const pc=side==='peer'?'그 PC':'이 PC';
  return [
    '서명된 설치본을 컴퓨터 전체 설치(Program Files)로 설치합니다.',
    `${pc}의 AgentsToZ Viewer에서 「OPS 등록 요청」을 누르고 Windows Hello로 확인합니다.`,
    '관리 기기에서 그 등록 요청을 승인합니다.',
    `${pc}의 Viewer에서 「OPS 수신 활성화」를 누릅니다.`,
  ];
}
/** The heading over the steps. */
export const WINDOWS_OPS_STEPS_TITLE='Windows PC가 OPS 작업을 받으려면 (그 PC에서 순서대로)';
export const WINDOWS_OPS_SELF_STEPS_TITLE='이 PC가 OPS 작업을 받으려면 (순서대로)';
/** One line on what the dot and the badge mean: a running app is not one that can take work. */
export const WINDOWS_OPS_DOT_BADGE_LINE='기기 목록의 점은 그 기기의 앱이 켜져 있는지(하트비트)를, 배지는 작업을 받을 수 있는지를 뜻합니다 — 점이 켜져 있어도 작업은 아직 못 받을 수 있습니다.';

const PEER_NOTE_HEAD='Windows PC는 켜져 있어도 아직 OPS 작업을 받지 못합니다 — ';
const PEER_NOTE_TAIL=' 커뮤니티 입장은 그대로 유지됩니다.';
/**
 * The sentence under a Windows room that cannot take work, by what the observing device saw. Says what still works and why; never
 * words that read as a broken device (실패·오류·막힘·거절) or as one starting up (준비 중). No reason is an older sidecar.
 * The observer may be a Windows PC itself (#197): it is 「지금 쓰는 이 기기」, never 「이 Mac」 (RC review F3, 2026-12-07) — and
 * never a bare 「이 기기」, which other room notes use for the room's own device (agentstozRooms.ts). The reason codes keep
 * their `this-mac-` names — they are wire values, not words on screen.
 */
export function windowsOpsPeerWhy(reason:WindowsOpsPeerReason|undefined):string{
  return reason==='not-approved'?'승인된 OPS 수신 기기 목록에 그 PC가 아직 없습니다. 아래 순서를 마치면 같은 방에서 바로 맡길 수 있습니다.'
    :reason==='this-mac-unlinked'?'지금 쓰는 이 기기의 AgentsToZ가 인증된 커뮤니티 연결 없이 실행 중이라 그 PC의 승인 여부를 확인할 수 없습니다. 설치한 앱을 완전히 종료한 뒤 다시 열면(개발 서버로 실행 중이라면 설치한 앱에서 열면) 다시 확인합니다.'
    :reason==='this-mac-unauthorized'?'지금 쓰는 이 기기의 커뮤니티 인증이 현재 확인되지 않아 그 PC의 승인 여부를 확인할 수 없습니다. 지금 쓰는 이 기기의 「커뮤니티 입장·승인」에서 등록 상태를 확인해 주세요.'
    :reason==='check-unavailable'?'승인 목록을 지금 읽을 수 없어 그 PC의 승인 여부를 확인하지 못했습니다. 잠시 뒤 다시 확인합니다.'
    :reason==='project-only'?'그 PC는 OPS 수신 승인을 받았지만 OPS가 아니라 프로젝트만 커뮤니티에 공개했습니다. 그 PC에서 OPS를 커뮤니티에 공개하면 같은 방에서 바로 맡길 수 있습니다.'
    :'그 PC의 OPS 수신 승인이 아직 확인되지 않았습니다. 아래 순서를 마치면 같은 방에서 바로 맡길 수 있습니다.';
}

/** Display copy for the local room. */
export function windowsOpsPeerNote(reason:WindowsOpsPeerReason|undefined):string{
  return PEER_NOTE_HEAD+windowsOpsPeerWhy(reason)+PEER_NOTE_TAIL;
}

/** Why this install cannot take OPS work, in one sentence (the Windows app and the refusals it sends). */
export function windowsOpsSelfWhy(reason:WindowsOpsSelfReason):string{
  switch(reason){
    case 'source-run':return '이 실행은 설치한 앱이 아니어서 OPS 작업을 받지 않습니다.';
    case 'unsigned-build':return '이 설치본은 서명된 본 앱 확인 정보 없이 빌드돼, 다른 기기가 맡긴 작업을 확인할 수 없습니다.';
    case 'per-user-install':return '이 설치본이 서명된 컴퓨터 전체 설치(Program Files)로 확인되지 않았습니다 — 사용자별 설치이거나 서명이 맞지 않습니다.';
    case 'authority-missing':return '서명된 본 앱은 확인됐지만 이 PC에 AgentsToZ 커뮤니티 권한 서비스가 없거나 실행 중이 아닙니다.';
    case 'link-lost':return '본 앱과의 비공개 연결이 닫혔습니다. AgentsToZ를 완전히 종료한 뒤 다시 열면 다시 연결합니다.';
    case 'not-enrolled':return '이 PC가 OPS 수신 기기로 등록·승인되지 않았습니다.';
    case 'local-off':return '이 PC의 커뮤니티 연결이 이 PC에서 꺼져 있습니다. 다시 켜려면 OPS 등록을 다시 요청하고 관리 기기에서 승인받아야 합니다.';
    case 'console-refused':return '이 PC의 커뮤니티 권한 서비스가 요청에 서명하지 않았습니다 — 화면이 잠겨 있거나, 원격 데스크톱이나 연결이 끊긴 세션에서는 서명하지 않습니다. 이 PC 앞에서 잠금을 풀면 다음 확인 때 다시 받습니다. 계속되면 「커뮤니티 기기 등록·승인」에서 승인 상태를 확인해 주세요.';
    case 'registration-unconfirmed':return '커뮤니티가 이 PC의 요청을 받지 않아 OPS 수신 등록·승인을 확인하지 못했습니다. 「커뮤니티 기기 등록·승인」에서 이 PC의 등록 상태를 확인해 주세요.';
    case 'check-unavailable':return '커뮤니티 우편함을 방금 읽지 못했습니다 — 네트워크나 커뮤니티 중계(Cloudflare)에 닿지 않았을 수 있습니다. 잠시 뒤 다시 확인해 주세요.';
    case 'not-in-community':return '이 PC가 아직 커뮤니티에 입장하지 않아 다른 기기가 맡긴 작업이 오지 않습니다. 「커뮤니티 입장·승인」(아젠투지 설정 옆)에서 커뮤니티에 입장해 주세요 — 입장해야 OPS 등록·승인 상태도 확인할 수 있습니다.';
  }
}
/**
 * Why this install cannot send over the authenticated link (`OPS_REQUEST_SENDER_NOT_ENROLLED`, review F7): only the link-level
 * reasons explain a missing transport, and the unsigned build gets a sentence about sending, not about other devices' work.
 * Null for a source run (the plain sentence is right there) and for mailbox reasons, which need a transport to arise.
 */
export function windowsOpsSenderWhy(reason:WindowsOpsSelfReason):string|null{
  switch(reason){
    case 'unsigned-build':return '이 설치본은 서명된 본 앱 확인 정보 없이 빌드돼 인증된 커뮤니티 연결을 만들 수 없습니다.';
    case 'per-user-install':case 'authority-missing':case 'link-lost':return windowsOpsSelfWhy(reason);
    default:return null;
  }
}
/** Which step a self reason resumes at (1-based), or null when the steps do not apply (reopen, unlock, wait, enter, or not installed). */
export function windowsOpsSelfStepStart(reason:WindowsOpsSelfReason):number|null{
  switch(reason){
    case 'unsigned-build':case 'per-user-install':case 'authority-missing':return 1;
    case 'not-enrolled':case 'local-off':return 2;
    default:return null;
  }
}
/**
 * The refusal sentence a Windows install sends instead of 「이 실행(개발 서버)…」 when it is an install that cannot take OPS
 * work. Null when the reason is a source run (the existing sentence is right there) or nothing is known.
 */
export function windowsOpsReceiveOffMessage(status:WindowsOpsSelfStatus|null):string|null{
  if(!status||status.receive!=='blocked'||!status.reason||status.reason==='source-run')return null;
  const start=windowsOpsSelfStepStart(status.reason);
  const next=start===null?'':` 받으려면 이 PC에서 ${windowsOpsReceiveSteps('self').slice(start-1).map((step,index)=>`${['①','②','③','④'][start-1+index]} ${step}`).join(' ')}`;
  return `이 Windows PC의 AgentsToZ는 OPS 작업을 받을 수 없습니다 — ${windowsOpsSelfWhy(status.reason)}${next}`;
}
