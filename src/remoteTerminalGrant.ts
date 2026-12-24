import {normalizeWorkspaceScopes,type MobileWorkspaceScope} from './mobileWorkspaceProtocol';
import {normalizeHistoryScopes,type RemoteHistoryScope} from './workroomHistoryRemoteProtocol';
/** Device consent is independent of the current transport owner and of legacy session consent. */
export type RemoteTerminalGrantScope =
 | {kind:'targets';targetIds:readonly string[]}
 | {kind:'controller-created-projects';workspaceRoots:readonly {workspaceRootId:string;identityHash:string}[]};
/** `historyScopes` is a separate, versioned field: readers before it ignore an unknown key (rollback keeps working and
 *  grants nothing), while `workspaceScopes` readers reject unknown names. Absent = no history access. */
export interface RemoteTerminalGrant {workspaceScopes?:MobileWorkspaceScope[];historyScopes?:RemoteHistoryScope[];filesRead?:{targetId:string;revision:number};automationManage?:{targetId:string;revision:number};externalSessionsRead?:{targetId:string;revision:number};externalSessionsFocus?:{targetId:string;revision:number};voiceRemoteOps?:{targetId:string;revision:number};hostId:string;controllerId:string;scope:RemoteTerminalGrantScope;grantedAt:string;expiresAt:string;revision:number;revokedAt:string|null}
export interface RemoteTerminalGrantStore {
 find(hostId:string,controllerId:string):Promise<RemoteTerminalGrant|null>;
 update(grant:RemoteTerminalGrant,expectedRevision:number|null):Promise<boolean>;
}
export const REMOTE_TERMINAL_GRANT_TTL_MS=30*24*60*60*1000;
const identifier=(x:unknown):x is string=>typeof x==='string'&&x.length>0&&x.length<=256;
export function validateRemoteTerminalGrant(g:RemoteTerminalGrant):void {
 if(!g||!identifier(g.hostId)||!identifier(g.controllerId)||!Number.isSafeInteger(g.revision)||g.revision<1||!Number.isFinite(Date.parse(g.grantedAt))||!Number.isFinite(Date.parse(g.expiresAt))||Date.parse(g.expiresAt)<=Date.parse(g.grantedAt)||Date.parse(g.expiresAt)-Date.parse(g.grantedAt)>REMOTE_TERMINAL_GRANT_TTL_MS||g.revokedAt!==null&&!Number.isFinite(Date.parse(g.revokedAt)))throw new Error('워크룸 기기 권한 형식이 올바르지 않습니다.');
 if(g.workspaceScopes!==undefined)normalizeWorkspaceScopes(g.workspaceScopes);
 if(g.historyScopes!==undefined)normalizeHistoryScopes(g.historyScopes);
 const scope=g.scope;
 if(scope?.kind==='targets') {if(!Array.isArray(scope.targetIds)||!scope.targetIds.length||scope.targetIds.length>256||!scope.targetIds.every(identifier)||new Set(scope.targetIds).size!==scope.targetIds.length)throw new Error('허용 프로젝트를 확인하세요.');}
 else if(scope?.kind==='controller-created-projects') {if(!Array.isArray(scope.workspaceRoots)||!scope.workspaceRoots.length||scope.workspaceRoots.length>64||!scope.workspaceRoots.every(r=>identifier(r.workspaceRootId)&&identifier(r.identityHash)))throw new Error('허용 작업 폴더를 확인하세요.');}
 else throw new Error('워크룸 권한 범위를 확인하세요.');
 if(g.workspaceScopes?.includes('files.read'))throw new Error('파일·변경 권한의 저장 형식을 확인하세요.');
 if(g.workspaceScopes?.includes('automation.manage'))throw new Error('워크룸 예약 권한의 저장 형식을 확인하세요.');
 if(g.workspaceScopes?.includes('external-sessions.read'))throw new Error('외부 AI 세션 권한의 저장 형식을 확인하세요.');
 if(g.workspaceScopes?.includes('voice.remote-ops'))throw new Error('다른 기기 OPS 음성 권한의 저장 형식을 확인하세요.');
}
/** Rollbacks ignore the separate field. Even a legacy writer that spreads old data cannot retain consent in a new revision. */
export function remoteTerminalFilesScope(g:RemoteTerminalGrant):string|null {
 const read=g.filesRead,scope=g.scope;
 return read&&typeof read==='object'&&Object.keys(read).length===2&&read.revision===g.revision&&scope.kind==='targets'
   &&scope.targetIds.length===1&&read.targetId===scope.targetIds[0]?read.targetId:null;
}
/** A new grant revision requires a new approval for future mobile schedule executions. */
export function remoteTerminalAutomationScope(g:RemoteTerminalGrant):string|null {
 const ability=g.automationManage,scope=g.scope;
 return ability&&typeof ability==='object'&&Object.keys(ability).length===2&&ability.revision===g.revision
   &&scope.kind==='targets'&&scope.targetIds.length===1&&scope.targetIds[0]===ability.targetId?ability.targetId:null;
}
/** Separate field is ignored by older hosts; revision binding invalidates it on legacy saves. */
export function remoteTerminalExternalSessionsScope(g:RemoteTerminalGrant):string|null {
 const read=g.externalSessionsRead,scope=g.scope;
 return read&&typeof read==='object'&&Object.keys(read).length===2&&read.revision===g.revision&&scope.kind==='targets'
   &&scope.targetIds.length===1&&read.targetId===scope.targetIds[0]?read.targetId:null;
}
/** Window focus requires its own current approval alongside project-scoped listing access. */
export function remoteTerminalExternalFocusScope(g:RemoteTerminalGrant):string|null {
 const target=remoteTerminalExternalSessionsScope(g),focus=g.externalSessionsFocus;
 return target&&focus&&typeof focus==='object'&&Object.keys(focus).length===2
   &&focus.targetId===target&&focus.revision===g.revision?target:null;
}
export function preserveRemoteTerminalExternalFocus(prior:RemoteTerminalGrant|null,features:ReturnType<typeof remoteTerminalFeaturesForSave>,revision:number) {
 const target=features.externalSessionsRead?.targetId;
 return prior&&target&&remoteTerminalExternalFocusScope(prior)===target
   ? {externalSessionsFocus:{targetId:target,revision}} : {};
}
export function remoteTerminalWorkspaceFeatures(g:RemoteTerminalGrant):MobileWorkspaceScope[]{
 return [...(g.workspaceScopes??[]),...(remoteTerminalFilesScope(g)?['files.read' as const]:[]),...(remoteTerminalAutomationScope(g)?['automation.manage' as const]:[]),
   ...(remoteTerminalExternalSessionsScope(g)?['external-sessions.read' as const]:[]),...(remoteTerminalVoiceOpsTarget(g)?['voice.remote-ops' as const]:[])];
}
export function remoteTerminalVoiceOpsTarget(g:RemoteTerminalGrant):string|null{
 const proof=g.voiceRemoteOps;
 return proof&&proof.revision===g.revision&&typeof proof.targetId==='string'&&g.workspaceScopes?.includes('voice.use')
   &&g.scope.kind==='targets'&&g.scope.targetIds.includes(proof.targetId)?proof.targetId:null;
}
export function remoteTerminalFeaturesForSave(workspaceScopes:MobileWorkspaceScope[],scope:RemoteTerminalGrantScope,revision:number,opsTargetId?:string|null){
 const files=workspaceScopes.includes('files.read'),external=workspaceScopes.includes('external-sessions.read');
 const automation=workspaceScopes.includes('automation.manage');
 const voiceOps=workspaceScopes.includes('voice.remote-ops');
 if((files||external)&&(scope.kind!=='targets'||scope.targetIds.length!==1))throw Error('파일·외부 세션 권한에는 프로젝트 또는 워크트리 하나를 선택하세요.');
 if(automation&&(scope.kind!=='targets'||scope.targetIds.length!==1))throw Error('워크룸 예약을 관리할 프로젝트 또는 워크트리 하나를 선택하세요.');
 if(voiceOps&&(!opsTargetId||scope.kind!=='targets'||!scope.targetIds.includes(opsTargetId)||!workspaceScopes.includes('voice.use')))
   throw Error('다른 기기 OPS에 작업을 맡기려면 운영 프로젝트와 음성 대화 권한을 함께 선택하세요.');
 const target=scope.kind==='targets'?scope.targetIds[0]:undefined;
 return {workspaceScopes:workspaceScopes.filter(feature=>feature!=='files.read'&&feature!=='external-sessions.read'&&feature!=='voice.remote-ops'&&feature!=='automation.manage'),
   ...(automation?{automationManage:{targetId:target!,revision}}:{}),
   ...(files?{filesRead:{targetId:target!,revision}}:{}),...(external?{externalSessionsRead:{targetId:target!,revision}}:{}),
   ...(voiceOps?{voiceRemoteOps:{targetId:opsTargetId!,revision}}:{})};
}
/** A scoped consent-only edit: no client-provided authority replaces the stored grant. The store still uses revision CAS. */
export function remoteTerminalExternalSessionsUpdate(g:RemoteTerminalGrant,expectedRevision:number,expectedTargetId:string,enabled:boolean,focus?:boolean):RemoteTerminalGrant {
 if(!Number.isSafeInteger(expectedRevision)||g.revision!==expectedRevision||typeof enabled!=='boolean'||g.scope.kind!=='targets'||g.scope.targetIds.length!==1||g.scope.targetIds[0]!==expectedTargetId)throw Error('워크룸 권한 또는 선택한 프로젝트가 변경되었습니다. 다시 확인하세요.');
 const scopes:MobileWorkspaceScope[]=remoteTerminalWorkspaceFeatures(g).filter(s=>s!=='external-sessions.read');
 if(enabled)scopes.push('external-sessions.read');
 const revision=g.revision+1, {filesRead:_files,externalSessionsRead:_external,externalSessionsFocus:_focus,voiceRemoteOps:_voiceOps,...rest}=g;
 const allowFocus=enabled&&(focus??(remoteTerminalExternalFocusScope(g)===expectedTargetId));
 return {...rest,...remoteTerminalFeaturesForSave(scopes,g.scope,revision,remoteTerminalVoiceOpsTarget(g)),
   ...(allowFocus?{externalSessionsFocus:{targetId:expectedTargetId,revision}}:{}),revision};
}
/** Carrying the separately approved external scope through a general save must use the listing's revision. */
export function remoteTerminalAssertSaveRevision(prior:RemoteTerminalGrant|null,expected:unknown,workspaceScopes:unknown):void {
 if(Array.isArray(workspaceScopes)&&workspaceScopes.includes('external-sessions.read')&&expected===undefined)throw Error('외부 AI 세션 권한을 다시 확인하세요.');
 if(Array.isArray(workspaceScopes)&&workspaceScopes.includes('voice.remote-ops')&&expected===undefined)throw Error('다른 기기 OPS 음성 권한을 다시 확인하세요.');
 if(Array.isArray(workspaceScopes)&&workspaceScopes.includes('automation.manage')&&expected===undefined)throw Error('워크룸 예약 권한을 다시 확인하세요.');
 if(expected!==undefined&&(!Number.isSafeInteger(expected)||(expected as number)<0||(prior?.revision??0)!==expected))throw Error('워크룸 권한이 변경되었습니다. 다시 확인하세요.');
}
export interface RemoteTerminalGrantBinding {hostId:string;controllerId:string;expiresAt:string}
export function remoteTerminalGrantValid(g:RemoteTerminalGrant|null,b:RemoteTerminalGrantBinding,now=Date.now()):g is RemoteTerminalGrant {
 if(!g)return false;
 try{validateRemoteTerminalGrant(g);}catch{return false;}
 return g.hostId===b.hostId&&g.controllerId===b.controllerId&&g.revokedAt===null&&Date.parse(g.grantedAt)<=now&&now<Math.min(Date.parse(g.expiresAt),Date.parse(b.expiresAt));
}
/** Editing a live device grant must not drop a temporarily unavailable checkout. Only its already-approved
 * target IDs may be retained without inventory evidence; additions still require current registration.
 * This does not authorize execution: each request resolves the current target again in the gateway. */
export function remoteTerminalGrantTargetsForSave(requested:readonly string[],registered:ReadonlySet<string>,prior:RemoteTerminalGrant|null,binding:RemoteTerminalGrantBinding,now=Date.now()):string[] {
 const retained=remoteTerminalGrantValid(prior,binding,now)&&prior.scope.kind==='targets'?new Set(prior.scope.targetIds):new Set<string>();
 if(!requested.length||requested.length>256||new Set(requested).size!==requested.length||requested.some(id=>!identifier(id)||!registered.has(id)&&!retained.has(id)))throw Error('등록된 프로젝트만 허용할 수 있습니다.');
 return [...requested];
}
export interface RemoteTerminalCreatedProjectEvidence {controllerId:string;workspaceRootId:string;identityHash:string;registered:boolean}
export function remoteTerminalGrantAllowsTarget(g:RemoteTerminalGrant,targetId:string,evidence?:RemoteTerminalCreatedProjectEvidence):boolean {
 return g.scope.kind==='targets'?g.scope.targetIds.includes(targetId):!!evidence&&evidence.registered&&evidence.controllerId===g.controllerId&&g.scope.workspaceRoots.some(r=>r.workspaceRootId===evidence.workspaceRootId&&r.identityHash===evidence.identityHash);
}
/** The scope a device's Workroom history permission was granted for, in the shape of the `/access` save body. Only on the
 *  Mac's local management listing (never on the relay wire), so the Mac panel's save — which replaces the scope — carries
 *  history only into the scope a person approved it for. A folder no longer the one granted (its identity changed or it is
 *  gone) is left out. Null when the grant holds no history. */
export function remoteTerminalHistoryGrantScope(g:RemoteTerminalGrant,roots:readonly {workspaceRootId:string;path:string}[],identityOf:(path:string)=>string):{targetIds:string[]}|{workspaceRootIds:string[]}|null {
 if(!g.historyScopes?.length)return null;
 return remoteTerminalGrantScopeForListing(g,roots,identityOf);
}
/** Local management only: expose the actual grant scope, retaining only roots whose identity is still verified. */
export function remoteTerminalGrantScopeForListing(g:RemoteTerminalGrant,roots:readonly {workspaceRootId:string;path:string}[],identityOf:(path:string)=>string):{targetIds:string[]}|{workspaceRootIds:string[]} {
 if(g.scope.kind==='targets')return {targetIds:[...g.scope.targetIds]};
 return {workspaceRootIds:g.scope.workspaceRoots.filter(granted=>{
  const root=roots.find(r=>r.workspaceRootId===granted.workspaceRootId);
  if(!root)return false;
  try{return identityOf(root.path)===granted.identityHash}catch{return false}
 }).map(granted=>granted.workspaceRootId)};
}
