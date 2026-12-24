/**
 * The person-facing sentences for a refused community control call, with no imports, so the phone portal and the
 * same-Wi-Fi QR page can recognize them too. Those surfaces receive only the text (`terminal.result.error`; a code would
 * be a DTO change), and there 「이 기기」, meaning the Mac that sent it, reads as the phone itself.
 * `communityControlFailure.ts` classifies the failure on the Mac and re-exports these; `communityFailureOnPhone` in
 * remoteControlScreenText.ts says the same thing from the phone's side.
 */
export type CommunityControlTextPurpose='agent'|'teams';
/**
 * A narrower wording under the same code. `not-connected` (Phase 1 C7): a runtime build whose Control has no confirmed
 * anchor answers COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED, but what the person must do is connect this Mac to their own
 * community once, not register it in the Viewer. `windows-peer` (2026-12-06, F5): COMMUNITY_COMPONENT_PEER_UNAVAILABLE for a target
 * that reported Windows. Its app has no code signing yet, so it reads as that PC's state rather than a registration to fix.
 * Not in `communityControlSentences()`: the sentence names no 「이 기기」, so a phone shows it as it is.
 */
export type CommunityControlTextVariant='not-connected'|'windows-peer';

const APPROVAL_SCREEN='「커뮤니티 기기 등록·승인」';
const featureName=(purpose:CommunityControlTextPurpose|undefined)=>purpose==='teams'?'「Teams 작업」':'「에이전트 통신」';

const TEXT:Record<string,(purpose?:CommunityControlTextPurpose)=>string>={
  COMMUNITY_COMPONENT_MAIN_UNVERIFIED:()=>'이 기기의 AgentsToZ Control 연결이 확인되지 않았습니다. AgentsToZ를 다시 연 뒤 다시 보내세요.',
  COMMUNITY_COMPONENT_REFUSED:()=>'이 기기의 AgentsToZ Control이 커뮤니티 요청을 받지 않았습니다. Control이 켜져 있는지 확인하세요.',
  // Control answered: its community key did not sign (iPhone QA 2026-11-10). These two say 「이 Mac」, not 「이 기기」: Control is
  // Mac-only, and a phone that does not know these sentences yet shows them as they are — 「이 기기」 would read as the phone.
  COMMUNITY_COMPONENT_SCREEN_LOCKED:()=>'이 Mac의 화면이 잠겨 있어 AgentsToZ Control이 커뮤니티 요청에 서명하지 못했습니다. 이 Mac의 잠금을 푼 뒤 다시 보내세요.',
  COMMUNITY_COMPONENT_SIGNATURE_REFUSED:()=>`이 Mac의 AgentsToZ Control이 켜져 있지만 커뮤니티 요청에 서명하지 않았습니다. 화면이 잠겨 있으면 잠금을 푼 뒤 다시 보내고, 계속되면 ${APPROVAL_SCREEN}에서 이 Mac의 승인 상태를 확인하세요.`,
  // R2 (2026-11-10): Control could not read its registration record while the screen was not locked. The record is very likely
  // intact, so this must not send the person to register again; reopening Control reads it again.
  COMMUNITY_COMPONENT_STORE_UNREADABLE:()=>'이 Mac의 AgentsToZ Control이 커뮤니티 등록 기록을 읽지 못했습니다. 다시 등록할 필요는 없습니다. 잠시 뒤 다시 보내고, 계속되면 메뉴 막대에서 AgentsToZ Control을 종료했다가 다시 연 뒤 다시 보내세요.',
  COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED:()=>`이 기기가 커뮤니티 간편 등록을 마치지 않았습니다. AgentsToZ Viewer의 ${APPROVAL_SCREEN}에서 이 기기를 등록하세요.`,
  // Control's local off (e.g. 「상시 허용 끄기」) holds until a new owner-reviewed revision: no Control toggle undoes it
  // (native/computer-use CommunityControlService.disable). So the way back is a new registration request and approval.
  COMMUNITY_COMPONENT_LOCAL_OFF:()=>`이 기기에서 커뮤니티 연결이 꺼졌습니다. 다시 켜려면 AgentsToZ Viewer의 ${APPROVAL_SCREEN}에서 등록을 다시 요청하고 관리 기기에서 승인하세요.`,
  COMMUNITY_COMPONENT_CONTEXT_INVALID:()=>`이 기기의 커뮤니티 등록 정보를 확인하지 못했습니다. ${APPROVAL_SCREEN}에서 등록 상태를 다시 확인하세요.`,
  COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED:purpose=>`이 기기에 ${featureName(purpose)} 기능이 승인되지 않았습니다. ${APPROVAL_SCREEN}에서 ${featureName(purpose)}을 승인하세요.`,
  COMMUNITY_COMPONENT_NOT_AUTHORIZED:()=>`이 기기의 커뮤니티 승인이 현재 등록과 맞지 않습니다. ${APPROVAL_SCREEN}에서 이 기기를 다시 승인하세요.`,
  COMMUNITY_ACCESS_UNAVAILABLE:()=>'커뮤니티 승인 서버에 연결하지 못했습니다. 네트워크를 확인한 뒤 다시 보내세요.',
  COMMUNITY_ACCESS_REFUSED:()=>`커뮤니티 승인 서버가 이 기기의 요청을 받지 않았습니다. ${APPROVAL_SCREEN}에서 등록 상태를 확인하세요.`,
  COMMUNITY_PEER_OFFLINE:()=>'상대 기기의 아젠투지 대화 연결이 현재 오프라인입니다. 요청은 보내지 않았습니다. 그 기기에서 AgentsToZ와 커뮤니티 연결을 확인한 뒤 같은 요청으로 다시 보내세요.',
  COMMUNITY_HANDSHAKE_TIMEOUT:()=>'상대 기기가 인증된 대화 연결을 제때 열지 못했습니다. 요청은 보내지 않았습니다. 잠시 뒤 같은 요청으로 다시 보내세요.',
  COMMUNITY_RELAY_UNREACHABLE:()=>'커뮤니티 중계(Cloudflare)에 연결하지 못했습니다. 네트워크를 확인한 뒤 다시 보내세요.',
  COMMUNITY_RELAY_TICKET_REFUSED:()=>`커뮤니티 중계가 이 기기의 연결 권한을 받지 않았습니다. ${APPROVAL_SCREEN}에서 이 기기의 승인을 확인하세요.`,
  COMMUNITY_COMPONENT_DIRECTORY_UNAVAILABLE:()=>'커뮤니티 기기 목록을 확인하지 못했습니다. 잠시 뒤 다시 보내고, 계속되면 두 기기의 등록 상태를 확인하세요.',
  // directory() keeps only peers whose current authorization carries this feature, so either gate can be missing.
  COMMUNITY_COMPONENT_PEER_UNAVAILABLE:purpose=>`상대 기기가 커뮤니티 등록을 마치지 않았거나 ${featureName(purpose)}이 승인되지 않았습니다. 상대 기기의 ${APPROVAL_SCREEN}을 확인하세요.`,
};
// These sentences explain a failed lookup without telling the reader to send the original work again.
const OPS_RECEIPT_READ_TEXT=new Map([
  ['COMMUNITY_COMPONENT_MAIN_UNVERIFIED','이 기기의 AgentsToZ Control 연결이 확인되지 않았습니다. AgentsToZ를 다시 여세요.'],
  ['COMMUNITY_COMPONENT_SCREEN_LOCKED','이 Mac의 화면이 잠겨 있어 AgentsToZ Control이 영수증 조회에 서명하지 못했습니다. 이 Mac의 잠금을 푸세요.'],
  ['COMMUNITY_COMPONENT_SIGNATURE_REFUSED',`이 Mac의 AgentsToZ Control이 영수증 조회에 서명하지 않았습니다. 화면 잠금과 ${APPROVAL_SCREEN}의 승인 상태를 확인하세요.`],
  ['COMMUNITY_COMPONENT_STORE_UNREADABLE','이 Mac의 AgentsToZ Control이 커뮤니티 등록 기록을 읽지 못했습니다. 계속되면 메뉴 막대에서 AgentsToZ Control을 종료했다가 다시 여세요.'],
  ['COMMUNITY_ACCESS_UNAVAILABLE','커뮤니티 승인 서버에 연결하지 못했습니다. 네트워크를 확인하세요.'],
  ['COMMUNITY_PEER_OFFLINE','상대 기기의 아젠투지 대화 연결이 현재 오프라인입니다. 그 기기에서 AgentsToZ와 커뮤니티 연결을 확인하세요.'],
  ['COMMUNITY_HANDSHAKE_TIMEOUT','상대 기기가 인증된 대화 연결을 제때 열지 못했습니다.'],
  ['COMMUNITY_RELAY_UNREACHABLE','커뮤니티 중계(Cloudflare)에 연결하지 못했습니다. 네트워크를 확인하세요.'],
  ['COMMUNITY_COMPONENT_DIRECTORY_UNAVAILABLE','커뮤니티 기기 목록을 확인하지 못했습니다. 계속되면 두 기기의 등록 상태를 확인하세요.'],
]);
const NOT_CONNECTED_TEXT='이 Mac은 아직 내 커뮤니티에 연결되지 않았습니다. 헬프데스크 →「내 커뮤니티 만들기·연결」을 한 번 하면 켜집니다.';
export const COMMUNITY_CONTROL_WINDOWS_PEER_TEXT='상대 Windows PC가 지금 인증된 커뮤니티 기기 목록에 없어 요청은 보내지 않았습니다. Windows 앱은 아직 코드 서명이 없어 이렇게 될 수 있으며, 기기 고장은 아닙니다. 그 PC가 작업을 받도록 승인돼 있었다면 그 PC에서 AgentsToZ를 연 뒤 같은 요청으로 다시 보내세요. 커뮤니티 입장은 그대로 유지됩니다.';
const VARIANT_TEXT:Record<string,Partial<Record<CommunityControlTextVariant,string>>>={
  COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED:{'not-connected':NOT_CONNECTED_TEXT},
  COMMUNITY_COMPONENT_PEER_UNAVAILABLE:{'windows-peer':COMMUNITY_CONTROL_WINDOWS_PEER_TEXT},
};
/** Word for word today's generic text: an unclassified failure keeps reading exactly as it always has. */
export const COMMUNITY_CONTROL_FALLBACK_TEXT='커뮤니티 간편 등록 상태와 Cloudflare 연결을 확인하세요.';
/** The older prefix rules in agentDialogueHost.controlRpc (`IDENTITY_`, `PEER_`/`TARGET_` codes). */
export const COMMUNITY_CONTROL_IDENTITY_TEXT='이 기기의 커뮤니티 등록과 AgentsToZ 프로필을 확인하세요.';
export const COMMUNITY_CONTROL_PEER_TEXT='상대 기기의 커뮤니티 등록과 연결 상태를 확인하세요.';

/**
 * The person-facing sentence for a classified code, or null so the caller keeps its older prefix rules. A variant the
 * code does not have is ignored: the code's own sentence stands.
 */
export function communityControlFailureText(code:string,purpose?:CommunityControlTextPurpose,variant?:CommunityControlTextVariant,intent?:'ops-receipt-read'):string|null{
  if(!Object.prototype.hasOwnProperty.call(TEXT,code))return null;
  const narrowed=variant&&Object.prototype.hasOwnProperty.call(VARIANT_TEXT,code)?VARIANT_TEXT[code]![variant]:undefined;
  return narrowed??(intent==='ops-receipt-read'?OPS_RECEIPT_READ_TEXT.get(code):undefined)??TEXT[code]!(purpose);
}
export const COMMUNITY_CONTROL_FAILURE_CODES:readonly string[]=Object.freeze(Object.keys(TEXT));

/** Gates that were only out of reach just then (the issuer, the relay, the directory read): asking again can pass. */
const PASSING_CODES:ReadonlySet<string>=new Set(['COMMUNITY_ACCESS_UNAVAILABLE','COMMUNITY_RELAY_UNREACHABLE','COMMUNITY_COMPONENT_DIRECTORY_UNAVAILABLE','COMMUNITY_PEER_OFFLINE','COMMUNITY_HANDSHAKE_TIMEOUT']);
/**
 * The sentences of a gate on the Mac that stays shut until a person acts (unlock the screen, approve, enroll, turn the
 * connection back on): the same request a moment later gets the same answer, and every one of them was refused before
 * anything was sent. The phone shows these at once instead of asking a second time (iPhone QA 2026-11-10: the refusal took
 * 5–15 s to appear, most of it a fixed wait and a second round trip that could only be refused again).
 */
export function communityControlSettledSentences():string[]{
  return [...new Set(COMMUNITY_CONTROL_FAILURE_CODES.filter(code=>!PASSING_CODES.has(code)).flatMap(code=>[TEXT[code]!('agent'),TEXT[code]!('teams')]))];
}

/**
 * Every sentence a Mac can send for a community gate, by code (both purposes; the older prefix and fallback sentences
 * under COMMUNITY_CONTROL_IDENTITY/_PEER/_FALLBACK). A phone surface matches a received message against these exactly.
 */
export function communityControlSentences():Record<string,string[]>{
  const sentences:Record<string,string[]>={};
  for(const code of COMMUNITY_CONTROL_FAILURE_CODES)sentences[code]=[...new Set([TEXT[code]!('agent'),TEXT[code]!('teams')])];
  // Its own key, so the phone can say it from its side (communityFailureOnPhone); the code stays ENROLLMENT_REQUIRED.
  sentences.COMMUNITY_COMPONENT_NOT_CONNECTED=[NOT_CONNECTED_TEXT];
  sentences.COMMUNITY_CONTROL_IDENTITY=[COMMUNITY_CONTROL_IDENTITY_TEXT];
  sentences.COMMUNITY_CONTROL_PEER=[COMMUNITY_CONTROL_PEER_TEXT];
  sentences.COMMUNITY_CONTROL_FALLBACK=[COMMUNITY_CONTROL_FALLBACK_TEXT];
  return sentences;
}

export const COMMUNITY_CONTROL_TERMINAL_ONLY_ERROR='다른 기기에서는 워크룸 터미널만 제어할 수 있습니다.';
/**
 * What a receiver says to a control kind it does not know. Senders read it, word for word, as «that Mac's AgentsToZ is
 * older than this feature» (opsRequestDispatch, computerUseRemoteProtocol, testerShardFanout): never change it, and never
 * use it for a kind this build knows.
 */
export const COMMUNITY_CONTROL_UNKNOWN_KIND_ERROR='지원하지 않는 기기 제어 요청입니다.';
/**
 * What a receiver says to a kind it knows but whose feature is turned off on that Mac (Tailscale design C7). Not the
 * unknown-kind sentence: that one would send the person to update a Mac that is already current.
 */
export const COMMUNITY_CONTROL_FEATURE_OFF_ERROR='그 Mac에서 이 기능이 꺼져 있습니다.';
