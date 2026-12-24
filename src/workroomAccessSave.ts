import type { MobileWorkspaceScope } from './mobileWorkspaceProtocol';
import { historyGrantFields, normalizeHistoryScopes, type RemoteHistoryScope } from './workroomHistoryRemoteProtocol';

/** The local `/access` request of the Mac project panel (`terminalLocalRequest(AI_TERMINAL_PREFIX+'/access', body)`). */
export type WorkroomAccessRequest = (body: Record<string, unknown>) => Promise<any>;
export type WorkroomAccessScope = { workspaceRootIds: string[] } | { targetIds: string[] };
export interface WorkroomAccessSave {
  owner: string; enabled: boolean; workspaceScopes: readonly MobileWorkspaceScope[];
  scope: WorkroomAccessScope;
}

const ids = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 256 && value.every(id => typeof id === 'string' && id.length > 0 && id.length <= 256);
/** The scope the listing says the history permission was granted for (`historyGrantScope`); null when absent or malformed. */
function grantScopeOf(value: unknown): WorkroomAccessScope | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== 1) return null;
  const v = value as Record<string, unknown>;
  if (keys[0] === 'targetIds' && ids(v.targetIds)) return { targetIds: [...v.targetIds] };
  if (keys[0] === 'workspaceRootIds' && ids(v.workspaceRootIds)) return { workspaceRootIds: [...v.workspaceRootIds] };
  return null;
}
/** The history scopes the Mac holds for `owner` in an `/access` listing and the scope they were granted for; null when
 *  the listing does not say (an older sidecar, no such connection) or says something malformed. */
export function grantedHistory(listing: unknown, owner: string): { scopes: RemoteHistoryScope[]; scope: WorkroomAccessScope | null } | null {
  const connections = (listing as { connections?: unknown } | null)?.connections;
  if (!Array.isArray(connections)) return null;
  const connection = connections.find(c => (c as { id?: unknown } | null)?.id === owner) as { historyScopes?: unknown; historyGrantScope?: unknown } | undefined;
  if (!connection || !Array.isArray(connection.historyScopes)) return null;
  let scopes: RemoteHistoryScope[];
  try { scopes = normalizeHistoryScopes(connection.historyScopes); } catch { return null; }
  return { scopes, scope: grantScopeOf(connection.historyGrantScope) };
}
/** A save within the granted scope: the same kind, and every project or folder it names was granted. Narrowing keeps the
 *  person's consent; another project, another folder or the other kind does not. */
export function historyScopeCovers(granted: WorkroomAccessScope, next: WorkroomAccessScope): boolean {
  const pick = (s: WorkroomAccessScope) => 'targetIds' in s ? { kind: 'targets', list: s.targetIds } : { kind: 'roots', list: s.workspaceRootIds };
  const g = pick(granted), n = pick(next);
  return g.kind === n.kind && n.list.length > 0 && n.list.every(id => g.list.includes(id));
}

/** Toggle only this scope against the just-read grant. The server preserves all other grant fields and checks CAS. */
export async function saveExternalSessionAccess(request:WorkroomAccessRequest,owner:string,targetId:string,enabled:boolean,stillCurrent:()=>boolean=()=>true,focus?:{enabled:boolean;grantRevision:number}):Promise<any>{
  const listing=await request({});
  if(!stillCurrent())throw Error('선택한 연결이나 프로젝트가 변경되었습니다. 다시 확인하세요.');
  const connection=Array.isArray(listing?.connections)?listing.connections.find((row:{id?:unknown})=>row?.id===owner):undefined;
  const scope=grantScopeOf(connection?.grantScope), revision=connection?.grantRevision;
  if(!scope||!('targetIds'in scope)||scope.targetIds.length!==1||scope.targetIds[0]!==targetId||!Number.isSafeInteger(revision)||revision<1||focus&&revision!==focus.grantRevision)
    throw Error('현재 연결의 프로젝트 범위가 다르거나 확인되지 않습니다. 선택한 범위·권한 적용을 먼저 확인하세요.');
  return request({owner,externalSessionsRead:enabled,...(focus===undefined?{}:{externalSessionsFocus:focus.enabled}),expectedGrantRevision:revision,expectedTargetId:targetId});
}

/**
 * The project panel's «워크룸 작업 허용» save. The grant store replaces a grant whole, and this panel does not edit the
 * phone's Workroom history permission (only the Mac's internet QR dialog does, inside a per-scope form). So the save carries
 * the history scopes the Mac holds right now — read fresh at save time, never from the panel's 5-second polling state,
 * which may still show a permission another window just turned off — and only when the saved scope stays within the one
 * history was granted for. A save to another project or folder carries none (`historyScopeChanged`): history would
 * otherwise move to a project nobody approved it for. When the grant cannot be read the save carries none either:
 * fail-closed, history off; `historyCarried` is null in that case.
 */
export async function saveWorkroomAccess(request: WorkroomAccessRequest, input: WorkroomAccessSave): Promise<{ result: any; historyCarried: RemoteHistoryScope[] | null; historyScopeChanged: boolean }> {
  let historyCarried: RemoteHistoryScope[] | null = null, historyScopeChanged = false;
  let expectedGrantRevision:number|undefined;
  const workspaceScopes:MobileWorkspaceScope[]=input.workspaceScopes.filter(scope=>scope!=='files.read'&&scope!=='external-sessions.read'&&scope!=='voice.remote-ops');
  if (input.enabled) {
    let granted: ReturnType<typeof grantedHistory> = null;
    try {
      const listing=await request({});
      granted=grantedHistory(listing,input.owner);
      const connection=Array.isArray(listing?.connections)?listing.connections.find((row:{id?:unknown})=>row?.id===input.owner):undefined;
      // New hosts report a revision even when this optional permission is off. Fence an approval made after this read too.
      if(connection&&Object.hasOwn(connection,'grantRevision')){
        if(connection.grantRevision===null)expectedGrantRevision=0;
        else if(Number.isSafeInteger(connection.grantRevision)&&connection.grantRevision>0)expectedGrantRevision=connection.grantRevision;
      }
      if(typeof connection?.filesTargetId==='string'&&'targetIds' in input.scope
        &&input.scope.targetIds.length===1&&input.scope.targetIds[0]===connection.filesTargetId)workspaceScopes.push('files.read');
      if(typeof connection?.externalSessionsTargetId==='string'&&'targetIds' in input.scope
        &&input.scope.targetIds.length===1&&input.scope.targetIds[0]===connection.externalSessionsTargetId
        &&Number.isSafeInteger(connection.grantRevision)&&connection.grantRevision>0){workspaceScopes.push('external-sessions.read');expectedGrantRevision=connection.grantRevision;}
      if(typeof connection?.voiceRemoteOpsTargetId==='string'&&connection.voiceRemoteOpsTargetId===listing.opsTargetId
        &&'targetIds' in input.scope&&input.scope.targetIds.includes(connection.voiceRemoteOpsTargetId)
        &&workspaceScopes.includes('voice.use')&&expectedGrantRevision)workspaceScopes.push('voice.remote-ops');
    } catch { granted = null; }
    if (granted && !granted.scopes.length) historyCarried = [];
    else if (granted?.scope && historyScopeCovers(granted.scope, input.scope)) historyCarried = granted.scopes;
    else if (granted?.scope) { historyCarried = []; historyScopeChanged = true; }
  }
  const result = await request({ owner: input.owner, enabled: input.enabled, rememberDevice: true, workspaceScopes,
    ...historyGrantFields(historyCarried ?? []), ...(expectedGrantRevision!==undefined?{expectedGrantRevision}:{}), ...input.scope });
  return { result, historyCarried, historyScopeChanged };
}
/** Said when the save left out a history permission: the scope moved away from the one it was granted for, or fail-closed
 *  dropped one the panel's last listing still showed. Otherwise null. */
export function workroomHistoryDropNotice(previous: readonly string[] | undefined, carried: readonly RemoteHistoryScope[] | null, scopeChanged = false): string | null {
  if (scopeChanged) return '저장한 허용 범위가 대화 기록 권한을 허용한 범위와 달라 그 권한은 끈 채로 저장했습니다. 새 범위에서도 필요하면 Mac의 외부 인터넷 QR 원격제어에서 다시 허용하세요.';
  return carried === null && !!previous?.length
    ? '이 기기의 대화 기록 권한을 확인하지 못해 그 권한은 끈 채로 저장했습니다. 필요하면 Mac의 외부 인터넷 QR 원격제어에서 다시 허용하세요.'
    : null;
}

/**
 * The two external-session consents a device holds for one project, as the Mac panels draw them: the list, and bringing a
 * listed session's existing window forward (「이 창 열기」). The host refuses the window without the list, so the two
 * checkboxes move together: turning the window on turns the list on, turning the list off turns the window off.
 * Each stays its own consent — the list alone never lets a phone move a window (2026-11-28).
 */
export interface ExternalSessionGrantDraft { list: boolean; focus: boolean }
export function toggleExternalSessionList(draft: ExternalSessionGrantDraft, checked: boolean): ExternalSessionGrantDraft {
  return {list: checked, focus: checked && draft.focus};
}
export function toggleExternalSessionFocus(draft: ExternalSessionGrantDraft, checked: boolean): ExternalSessionGrantDraft {
  return {list: checked || draft.list, focus: checked};
}
/** The focus field to send: only when this draft turns the window on, or changes a window consent that is saved now. */
export function externalSessionFocusSave(draft: ExternalSessionGrantDraft, savedFocus: boolean, grantRevision: number): {enabled: boolean; grantRevision: number} | undefined {
  return draft.focus || savedFocus ? {enabled: draft.list && draft.focus, grantRevision} : undefined;
}
/** Kept word for word: the phone's refusal (MOBILE_EXTERNAL_SESSION_FOCUS_PERMISSION) names this checkbox by its text. */
export const EXTERNAL_SESSION_FOCUS_LABEL = '이 기기에서 외부 AI 세션 창을 앞으로 가져오기';
export const EXTERNAL_SESSION_FOCUS_HINT = '휴대폰 세션 목록의 「이 창 열기」입니다. 목록의 세션 창이 이 Mac에서 이미 열려 있을 때만 그 창을 앞으로 가져오고, 휴대폰에 이 Mac 화면이 등록되어 있으면 이어서 그 화면을 엽니다. 앱을 새로 실행하거나 설치하지 않고, 다른 창이나 앱은 열지 않습니다.';
