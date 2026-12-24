/** Bounded, non-identifying observations for one explicitly approved project. */
export const MOBILE_EXTERNAL_SESSIONS_ACTION = 'external-sessions.list' as const;
export const MOBILE_EXTERNAL_SESSIONS_SCOPE = 'external-sessions.read' as const;
export const MOBILE_EXTERNAL_SESSIONS_PERMISSION = 'Mac의 워크룸 연결 권한 설정에서 이 프로젝트의 ‘외부 AI 세션 목록 보기’를 따로 허용하세요.';
export const MOBILE_EXTERNAL_SESSIONS_COMMUNITY_REFUSAL = '외부 AI 세션은 해당 Mac에 직접 연결해 확인하세요.';
export const MOBILE_EXTERNAL_SESSIONS_UPDATE_REQUIRED = 'Mac 앱 업데이트 필요 — 외부 AI 세션 목록을 지원하지 않습니다.';
export const MOBILE_EXTERNAL_SESSION_SURFACES = ['orca-floating','orca-worktree','cmux','iterm','terminal','vscode','desktop-app','claude-bg-agent','unknown'] as const;
export interface MobileExternalSession {
  agent: 'claude'|'codex';
  surface: typeof MOBILE_EXTERNAL_SESSION_SURFACES[number];
  presence: 'live'|'recent';
  ageSeconds: number;
}
export interface MobileExternalSessions { rows:MobileExternalSession[]; captureInstalled:boolean; codexCaptureAvailable:boolean }
export const MOBILE_EXTERNAL_SESSION_LIMIT = 20;
const plain = (v:unknown):v is Record<string,unknown> => !!v&&typeof v==='object'&&!Array.isArray(v);
const keys = (v:Record<string,unknown>, names:string[]) => Object.keys(v).length===names.length&&names.every(name=>Object.hasOwn(v,name));
/** Never accept provider IDs, paths, prompts, window titles or unknown fields on the wire. */
export function normalizeMobileExternalSessions(value:unknown):MobileExternalSessions {
  const fail=():never=>{throw Error('외부 AI 세션 목록 응답 형식이 올바르지 않습니다.');};
  if(!plain(value)||!keys(value,['rows','captureInstalled','codexCaptureAvailable'])||!Array.isArray(value.rows)||value.rows.length>MOBILE_EXTERNAL_SESSION_LIMIT||typeof value.captureInstalled!=='boolean'||typeof value.codexCaptureAvailable!=='boolean')return fail();
  const rows=value.rows.map((r:unknown):MobileExternalSession=>{
    if(!plain(r)||!keys(r,['agent','surface','presence','ageSeconds'])||!['claude','codex'].includes(r.agent as string)||!MOBILE_EXTERNAL_SESSION_SURFACES.includes(r.surface as MobileExternalSession['surface'])||!['live','recent'].includes(r.presence as string)||!Number.isSafeInteger(r.ageSeconds)||Number(r.ageSeconds)<0||Number(r.ageSeconds)>21600)return fail();
    return {agent:r.agent as MobileExternalSession['agent'],surface:r.surface as MobileExternalSession['surface'],presence:r.presence as MobileExternalSession['presence'],ageSeconds:r.ageSeconds as number};
  });
  return {rows,captureInstalled:value.captureInstalled,codexCaptureAvailable:value.codexCaptureAvailable};
}

/** w-ext-focus: the openable variant of the list. A separate action (not new keys on the list rows) so an older phone
 *  that strictly rejects unknown keys keeps reading `external-sessions.list` unchanged, and an older Mac refuses this
 *  action outright (the phone then falls back to the list without refs). */
export const MOBILE_EXTERNAL_SESSION_TARGETS_ACTION = 'external-sessions.targets' as const;
/** A separate read preserves the exact legacy focus reply during rolling updates. */
export const MOBILE_EXTERNAL_SESSION_VIEWER_ACTION = 'external-sessions.viewer' as const;
export const isScreenViewerFingerprint = (value:unknown):value is string => typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
/** Bring one listed session's own window forward on the Mac. Only a host-minted `sessionRef` names it. */
export const MOBILE_EXTERNAL_SESSION_FOCUS_ACTION = 'external-sessions.focus' as const;
export const MOBILE_EXTERNAL_SESSION_FOCUS_UPDATE_REQUIRED = 'Mac 앱 업데이트 필요 — 외부 AI 세션 창 열기를 지원하지 않습니다.';
/** Opaque, host-minted, short-lived. It carries no provider ID, path or window handle. */
export const MOBILE_EXTERNAL_SESSION_REF = /^xs_[0-9a-f]{32}$/;
export const MOBILE_EXTERNAL_SESSION_FOCUS_PERMISSION = 'Mac 연결 설정에서 이 기기의 ‘외부 AI 세션 창을 앞으로 가져오기’를 허용하세요.';
export const MOBILE_EXTERNAL_SESSION_REF_TTL_MS = 2*60_000;
export const isMobileExternalSessionRef = (v:unknown):v is string => typeof v==='string'&&MOBILE_EXTERNAL_SESSION_REF.test(v);
/** Why a row cannot be opened exactly. Fixed codes only: the phone never sees a host error string, path or title. */
export const MOBILE_EXTERNAL_SESSION_UNAVAILABLE = ['not-exact','no-window','unsupported'] as const;
export type MobileExternalSessionUnavailable = typeof MOBILE_EXTERNAL_SESSION_UNAVAILABLE[number];
export interface MobileExternalSessionTarget extends MobileExternalSession {
  /** Present only when the Mac can re-verify this session's exact window at open time. */
  ref: string|null;
  unavailable: MobileExternalSessionUnavailable|null;
}
export interface MobileExternalSessionTargets { rows:MobileExternalSessionTarget[]; captureInstalled:boolean; codexCaptureAvailable:boolean }
export function normalizeMobileExternalSessionTargets(value:unknown):MobileExternalSessionTargets {
  const fail=():never=>{throw Error('외부 AI 세션 목록 응답 형식이 올바르지 않습니다.');};
  if(!plain(value)||!keys(value,['rows','captureInstalled','codexCaptureAvailable'])||!Array.isArray(value.rows))return fail();
  const base=normalizeMobileExternalSessions({rows:value.rows.map(r=>plain(r)?{agent:r.agent,surface:r.surface,presence:r.presence,ageSeconds:r.ageSeconds}:r),captureInstalled:value.captureInstalled,codexCaptureAvailable:value.codexCaptureAvailable});
  const refs=new Set<string>();
  const rows=value.rows.map((r:unknown,i):MobileExternalSessionTarget=>{
    if(!plain(r)||!keys(r,['agent','surface','presence','ageSeconds','ref','unavailable']))return fail();
    const ref=r.ref===null?null:isMobileExternalSessionRef(r.ref)?r.ref:fail();
    const unavailable=r.unavailable===null?null:MOBILE_EXTERNAL_SESSION_UNAVAILABLE.includes(r.unavailable as MobileExternalSessionUnavailable)?r.unavailable as MobileExternalSessionUnavailable:fail();
    // Exactly one of the two: an openable row has a ref and no reason; any other row says why.
    if((ref===null)===(unavailable===null))return fail();
    if(ref!==null){if(refs.has(ref))return fail();refs.add(ref);}
    return {...base.rows[i]!,ref,unavailable};
  });
  return {rows,captureInstalled:base.captureInstalled,codexCaptureAvailable:base.codexCaptureAvailable};
}

/** Every refusal the Mac can give for an open. The phone shows its own sentence for each; nothing else crosses. */
export const MOBILE_EXTERNAL_SESSION_FOCUS_CODES = [
  'ref-expired',      // the ref is unknown, expired, or was minted for another phone or project
  'session-ended',    // the session is no longer observed (or aged out) in that project
  'session-moved',    // still observed, but no longer owned by the approved project or on the same surface
  'not-exact',        // the Mac cannot prove this session's own window (it would only open an app or a workspace)
  'target-stale',     // the surface no longer has exactly this session (cmux/Orca re-check failed)
  'app-unavailable',  // the owning app is not installed, not running or not ready (a phone press never starts it)
  'focus-failed',     // the app refused the switch
  'request-reused',   // this requestId already answered a different ref
] as const;
export type MobileExternalSessionFocusCode = typeof MOBILE_EXTERNAL_SESSION_FOCUS_CODES[number];
export type MobileExternalSessionFocus =
  | {status:'focused'; agent:'claude'|'codex'; surface:MobileExternalSession['surface']}
  | {status:'refused'; code:MobileExternalSessionFocusCode};
export function normalizeMobileExternalSessionFocus(value:unknown):MobileExternalSessionFocus {
  const fail=():never=>{throw Error('외부 AI 세션 창 열기 응답 형식이 올바르지 않습니다.');};
  if(!plain(value))return fail();
  if(value.status==='focused'){
    if(!keys(value,['status','agent','surface'])||!['claude','codex'].includes(value.agent as string)||!MOBILE_EXTERNAL_SESSION_SURFACES.includes(value.surface as MobileExternalSession['surface']))return fail();
    return {status:'focused',agent:value.agent as 'claude'|'codex',surface:value.surface as MobileExternalSession['surface']};
  }
  if(value.status==='refused'&&keys(value,['status','code'])&&MOBILE_EXTERNAL_SESSION_FOCUS_CODES.includes(value.code as MobileExternalSessionFocusCode))return {status:'refused',code:value.code as MobileExternalSessionFocusCode};
  return fail();
}
/** The phone's sentence for each refusal: what happened and what the person can do. */
export const MOBILE_EXTERNAL_SESSION_FOCUS_TEXT:Record<MobileExternalSessionFocusCode,string> = {
  'ref-expired':'목록이 오래되었습니다. 최근 세션을 다시 확인한 뒤 여세요.',
  'session-ended':'이 세션은 Mac에서 더 이상 관측되지 않습니다. 종료되었을 수 있어 창을 열지 않았습니다.',
  'session-moved':'이 세션의 프로젝트나 실행 위치가 바뀌어 창을 열지 않았습니다. 목록을 다시 확인하세요.',
  'not-exact':'Mac이 이 세션의 정확한 창을 확인할 수 없어 열지 않았습니다. Mac 화면에서 직접 찾아 주세요.',
  'target-stale':'Mac의 현재 창에서 이 세션을 하나로 확인하지 못해 이동하지 않았습니다.',
  'app-unavailable':'세션을 연 앱이 Mac에서 실행 중이 아니거나 준비되지 않아 이동하지 않았습니다. 휴대폰에서는 Mac의 앱을 새로 실행하지 않으니, Mac에서 그 앱을 연 뒤 다시 누르세요.',
  'focus-failed':'Mac에서 창 전환이 거부되었습니다. Mac 화면에서 직접 확인해 주세요.',
  'request-reused':'같은 요청이 다른 세션에 이미 쓰였습니다. 다시 눌러 주세요.',
};
